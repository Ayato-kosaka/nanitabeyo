import { seatingTodo, visualStatusOf } from "../ledger";
import { conflictsAt, isAutoMovable, occupiedRange, reservationsOfDay, tableIdsOf } from "@shared/domain/ledger/select";
import type { InboxItem, InboxKind, LedgerState, Reservation } from "@shared/domain/ledger/types";
import { toServiceTime } from "@shared/domain/serviceDate";
import type { BadgeTone } from "../../ui";
import { idsIn, isInHouse, kindOf, SECTIONS, type AttentionKind } from "./sections";

export type Attention = {
	key: string;
	/** 種別。同じ予約の項目は 1 件にまとめ、操作を決める種別を先頭に置く */
	kinds: readonly AttentionKind[];
	/** 受信した項目（kinds の順）。台帳の状態から出したものだけなら空 */
	items: readonly InboxItem[];
	/** 対象の予約。その日の台帳に無い予約（ほかの日の予約）は null */
	row: Reservation | null;
	/** occupied と、どちらの組も着席中の overlap のとき、先に卓を使用している予約と、その卓 */
	seated?: { row: Reservation; tableId: string };
	/** reseated は確認後に変わった予約の件数、freeze_confirm は卓が未確定の予約の組数 */
	count?: number;
	/** いつまでに対応するか。承認待ちは回答期限、来店の前に対応するものは来店時刻。時刻が決まっていなければ null */
	dueMs: number | null;
	/** 本日の営業日が終わるまでに対応するもの。期限を過ぎたものも含む */
	isDueToday: boolean;
	/** 対応する時刻を過ぎたもの */
	isOverdue: boolean;
	/** 来店済みで、席の用意を待っている */
	isWaiting: boolean;
};

const MINUTE = 60_000;
/** 次の予約のどのくらい前から «使用中» を知らせるか。早すぎると、ほとんどの卓が当てはまる */
const OCCUPIED_AHEAD_MS = 15 * MINUTE;
const TO_ANSWER = new Set<InboxKind>([...SECTIONS.reply, ...SECTIONS.check]);

/** 受信した項目のうち、対応するもの（新しい予約の通知は数えない） */
const inboxAttention = (state: LedgerState): InboxItem[] =>
	Object.values(state.inbox).filter((item) => item.status === "open" && TO_ANSWER.has(item.kind));

/** ほかの日の予約の来店時刻。受付管理の API が返す。まだ読めていなければ、項目が持つ時刻だけで決める */
export type StartOf = (reservationId: string) => number | null | undefined;

/**
 * #2242 要対応の一覧。左の移動と上部バーの件数・ホームのカードと表・受付管理が、すべてこれを数える。
 *
 * 【設計】
 * - 受信した項目（承認待ち・席の重複・通知の未達など）と、その日の台帳から分かるもの（未到着・使用中・未配席）を合わせる
 * - 1 組の予約は 1 件と数える。同じ予約に項目が 2 つあれば、種別を並べて 1 行にする
 * - 対応する時刻を過ぎたもの → 本日中 → 明日以降・期限なしの順に、それぞれ期限の早い順に並べる。来店済みで待っている組は先頭に置く
 * - 席の重複のうち、相手が着席中のものは «卓が使用中» として扱う（行う操作が同じため）
 * - 店舗を開く前の一覧と切り替えは、API が同じ条件で数える（api の attention-count.ts）。条件を変えるときは両方を直す
 * - 権限によって件数を変えない。閲覧のみの担当者にも、店長が見る件数と同じ件数を出す
 * - 本日以外の日付では、その日の予約に関するものだけに限る
 */
export function attentionOf(
	state: LedgerState,
	nowMs: number,
	{ isToday, startOf }: { isToday: boolean; startOf?: StartOf },
): Attention[] {
	const rows = reservationsOfDay(state);
	const own = new Map(rows.map((row) => [row.id, row]));
	const found: Found[] = [];
	for (const item of inboxAttention(state)) {
		const row = own.get(item.reservationId ?? "") ?? null;
		if (item.kind === "freeze_confirm" && item.payload.serviceDate === state.serviceDate) {
			const count = unsettledOf(state, nowMs).length;
			if (count > 0) found.push({ kind: "freeze_confirm", item, row: null, count });
			continue;
		}
		if (!isToday && !row) continue;
		const seated = item.kind === "overlap" && row ? keeperOf(state, item, row) : undefined;
		found.push({ kind: seated && !isInHouse(row!) ? "occupied" : kindOf(item), item, row, seated });
	}
	const reported = (row: Reservation, ...kinds: AttentionKind[]) =>
		found.some((one) => one.row?.id === row.id && kinds.includes(one.kind));

	const seated = rows.filter(isInHouse);
	const blocked = new Set<string>();
	for (const row of rows) {
		if (row.status === "requested" && !reported(row, "request")) found.push({ kind: "request", item: null, row });
		if (row.status !== "confirmed" || row.startMs - nowMs > OCCUPIED_AHEAD_MS) continue;
		const usedBy = (id: string) => seated.find((other) => tableIdsOf(state, other.id).includes(id));
		const tableId = tableIdsOf(state, row.id).find((id) => !state.tables[id]?.isShared && usedBy(id));
		const before = tableId && usedBy(tableId);
		if (!before) continue;
		blocked.add(row.id);
		if (!reported(row, "occupied")) found.push({ kind: "occupied", item: null, row, seated: { row: before, tableId } });
	}
	for (const row of rows) {
		// 卓が空かずに待たせている予約は «未到着» ではない
		const isLate = visualStatusOf(row, nowMs, state.settings).status === "late" && !blocked.has(row.id);
		if (isLate && !reported(row, "unattended")) found.push({ kind: "late", item: null, row });
		const isLoose = row.isUnassigned && ["hold", "requested", "confirmed"].includes(row.status);
		if (isLoose && !reported(row, "request", "unassigned")) found.push({ kind: "unassigned", item: null, row });
	}
	const { changed } = seatingTodo(state);
	if (changed > 0 && !found.some((one) => one.kind === "freeze_confirm")) {
		found.push({ kind: "reseated", item: null, row: null, count: changed });
	}

	const dateOf = (ms: number) => toServiceTime(new Date(ms), state.timeZone, state.settings.dayEndHour).serviceDate;
	const today = dateOf(nowMs);
	const groups = new Map<string, Found[]>();
	for (const one of found) {
		const key = one.row?.id ?? one.item?.reservationId ?? one.item?.id ?? one.kind;
		groups.set(key, [...(groups.get(key) ?? []), one]);
	}
	return [...groups]
		.map(([key, group]): Attention => {
			const sorted = group.toSorted((a, b) => rankOf(a.kind) - rankOf(b.kind));
			const dues = sorted.map((one) => dueOf(one, startOf)).filter((ms) => ms !== null);
			const { row } = sorted[0]!;
			const isWaiting = !!row && isLeftWaiting(row) && sorted.some((one) => NEEDS_TABLE.has(one.kind));
			// 予約の時刻より早く来店した組も、来店した時刻から待っている
			if (isWaiting) dues.push(row.arrivedMs!);
			const dueMs = dues.length > 0 ? Math.min(...dues) : null;
			return {
				key,
				kinds: [...new Set(sorted.map((one) => one.kind))],
				items: sorted.flatMap((one) => one.item ?? []),
				row,
				seated: sorted.find((one) => one.seated)?.seated,
				count: sorted.find((one) => one.count)?.count,
				dueMs,
				isDueToday: dueMs === null ? sorted.some((one) => isUrgent(one, isToday)) : dateOf(dueMs) <= today,
				isOverdue: dueMs !== null && dueMs <= nowMs,
				isWaiting,
			};
		})
		.sort(
			(a, b) =>
				Number(b.isWaiting) - Number(a.isWaiting) ||
				Number(b.isOverdue) - Number(a.isOverdue) ||
				Number(b.isDueToday) - Number(a.isDueToday) ||
				(a.dueMs ?? Infinity) - (b.dueMs ?? Infinity) ||
				rankOf(a.kinds[0]!) - rankOf(b.kinds[0]!) ||
				receivedOf(a) - receivedOf(b),
		);
}

/** 来店の登録はあるが、まだ着席していない */
const isLeftWaiting = (row: Reservation) => row.status === "confirmed" && row.arrivedMs !== null;
/** 卓が決まるか空くまで、お客様を案内できない種別 */
const NEEDS_TABLE = new Set<AttentionKind>(["occupied", "overlap", "blocked", "unassigned"]);

/** 確定するまで、自動配席が卓を変更する可能性のある予約 */
export const unsettledOf = (state: LedgerState, nowMs: number): Reservation[] =>
	reservationsOfDay(state).filter(
		(row) => ["hold", "requested", "confirmed"].includes(row.status) && isAutoMovable(state, row, nowMs),
	);

/** 席の重複の相手のうち、同じ卓に着席中の予約 */
function keeperOf(state: LedgerState, item: InboxItem, row: Reservation): Attention["seated"] {
	const tables = tableIdsOf(state, row.id);
	const found = conflictsAt(state, tables, occupiedRange(state, row), row.partySize, new Set([row.id])).reservationIds;
	for (const id of idsIn(item.payload, "reservationIds")) {
		const other = state.reservations[id];
		const tableId = tableIdsOf(state, id).find((one) => tables.includes(one));
		if (other && tableId && isInHouse(other) && found.includes(id)) return { row: other, tableId };
	}
	return undefined;
}

type Found = {
	kind: AttentionKind;
	item: InboxItem | null;
	row: Reservation | null;
	seated?: Attention["seated"];
	count?: number;
};

const numberIn = (item: InboxItem | null, key: string): number | null => {
	const value = item?.payload[key];
	return typeof value === "number" ? value : null;
};

/** 対応の期限。項目ごとの期限（回答・請求・削除）があればそれを、無ければ来店時刻を使う */
function dueOf({ kind, item, row }: Found, startOf: StartOf | undefined): number | null {
	if (kind === "request") return row?.requestExpiresMs ?? numberIn(item, "expiresMs");
	const own = numberIn(item, "untilMs") ?? numberIn(item, "dueMs");
	if (own !== null || kind === "payment") return own;
	const start = item?.reservationId ? startOf?.(item.reservationId) : null;
	return row?.startMs ?? start ?? numberIn(item, "startMs");
}

/** 期限の時刻が無い項目のうち、本日の営業に影響するもの。来店日時の分からない連携の不備も、本日の来店の可能性がある */
const URGENT = new Set<AttentionKind>([
	"unregistered",
	"correction",
	"offline_conflict",
	"web_guard",
	"freeze_confirm",
	"reseated",
	"pos_match",
	"voice",
	"occupied",
	"late",
]);
const isUrgent = ({ kind, item }: Found, isToday: boolean) =>
	// ほかの日の予約に関する項目は、来店時刻が読めるまで本日期限に入れない
	isToday && URGENT.has(kind) && !item?.reservationId && item?.payload.code !== "store_report";

/** 同じ予約の種別を並べる順。先頭の種別で操作が決まる */
const RANK: Partial<Record<AttentionKind, number>> = {
	request: 0,
	occupied: 1,
	// 重複した予約を統合すると、卓を選ぶ必要が無くなることがある
	duplicate: 2,
	unassigned: 3,
	overlap: 3,
	blocked: 3,
	late: 4,
	unattended: 4,
	unregistered: 5,
	delivery_failed: 6,
	payment: 7,
};
const rankOf = (kind: AttentionKind) => RANK[kind] ?? 8;
const receivedOf = ({ items }: Attention) => items[0]?.createdMs ?? 0;

/** 種別のラベルの色。赤は本日期限または期限の超過、黄は明日以降（ホームと受付管理で同じ） */
export const toneOf = (one: Pick<Attention, "isDueToday">): BadgeTone => (one.isDueToday ? "danger" : "warn");
