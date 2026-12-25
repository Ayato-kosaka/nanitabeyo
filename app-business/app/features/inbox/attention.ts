import { seatingTodo, visualStatusOf } from "../ledger";
import { reservationsOfDay, tableIdsOf } from "@shared/domain/ledger/select";
import type { InboxItem, InboxKind, LedgerState, Reservation } from "@shared/domain/ledger/types";
import { SECTIONS } from "./sections";

/** 台帳の状態から分かるもの。受信した項目（InboxKind）と合わせて «要対応» と呼ぶ */
export type LedgerAttention = "late" | "occupied" | "unassigned" | "reseated";
export type AttentionKind = InboxKind | LedgerAttention;
export type Attention = {
	key: string;
	kind: AttentionKind;
	/** 受信した項目。台帳の状態から出したものには無い */
	item: InboxItem | null;
	/** 対象の予約。その日の台帳に無い予約（ほかの日の予約）は null */
	row: Reservation | null;
	/** kind=occupied のとき、卓を使用中の予約と、その卓 */
	seated?: { row: Reservation; tableId: string };
	/** kind=reseated のとき、確認後に変わった予約の件数 */
	count?: number;
};

const MINUTE = 60_000;
/** 次の予約のどのくらい前から «使用中» を知らせるか。早すぎると、ほとんどの卓が当てはまる */
const OCCUPIED_AHEAD_MS = 15 * MINUTE;
const TO_ANSWER = new Set<InboxKind>([...SECTIONS.reply, ...SECTIONS.check]);

/** 受信した項目のうち、対応するもの（新しい予約の通知は数えない） */
const inboxAttention = (state: LedgerState): InboxItem[] =>
	Object.values(state.inbox).filter((item) => item.status === "open" && TO_ANSWER.has(item.kind));

/**
 * #2242 要対応の一覧。左の移動と上部バーの件数・ホームのカードと表・受付管理が、すべてこれを数える。
 *
 * 【設計】
 * - 受信した項目（承認待ち・席の重複・連絡の未達など）と、その日の台帳から分かるもの（未到着・使用中・未配席）を合わせる
 * - 同じ予約の同じ問題を 2 回数えない。配席できなかった予約は «席の重複» の項目としても届く
 * - 本日以外の日付では、その日の予約に関するものだけに限る
 */
export function attentionOf(
	state: LedgerState,
	nowMs: number,
	{ isToday, canSeat }: { isToday: boolean; canSeat: boolean },
): Attention[] {
	const rows = reservationsOfDay(state);
	const own = new Map(rows.map((row) => [row.id, row]));
	const found: Attention[] = [];
	for (const item of inboxAttention(state)) {
		const row = own.get(item.reservationId ?? "") ?? null;
		if (isToday || row) found.push({ key: item.id, kind: item.kind, item, row });
	}
	const reported = (row: Reservation, ...kinds: InboxKind[]) =>
		found.some((one) => one.row?.id === row.id && kinds.includes(one.kind as InboxKind));

	const seated = rows.filter((row) => row.status === "seated" || row.status === "paid");
	const blocked = new Set<string>();
	for (const row of rows) {
		if (row.status === "requested" && !reported(row, "request")) {
			found.push({ key: `request-${row.id}`, kind: "request", item: null, row });
		}
		if (row.status !== "confirmed" || row.startMs - nowMs > OCCUPIED_AHEAD_MS) continue;
		const tableId = tableIdsOf(state, row.id).find((id) => !state.tables[id]?.isShared);
		const before = tableId && seated.find((other) => tableIdsOf(state, other.id).includes(tableId));
		if (!before) continue;
		blocked.add(row.id);
		found.push({ key: `occupied-${row.id}`, kind: "occupied", item: null, row, seated: { row: before, tableId } });
	}
	for (const row of rows) {
		// 卓が空かずに待たせている予約は «未到着» ではない
		const isLate = visualStatusOf(row, nowMs, state.settings).status === "late" && !blocked.has(row.id);
		if (isLate && !reported(row, "unattended")) {
			found.push({ key: `late-${row.id}`, kind: "late", item: null, row });
		}
		const isLoose = row.isUnassigned && ["hold", "requested", "confirmed"].includes(row.status);
		if (isLoose && !reported(row, "request", "overlap")) {
			found.push({ key: `unassigned-${row.id}`, kind: "unassigned", item: null, row });
		}
	}
	const { changed } = seatingTodo(state);
	if (canSeat && changed > 0 && !found.some((one) => one.kind === "freeze_confirm")) {
		found.push({ key: "reseated", kind: "reseated", item: null, row: null, count: changed });
	}
	return found.sort((a, b) => rankOf(a.kind) - rankOf(b.kind) || startOf(a) - startOf(b));
}

/** 上から並べる順。お客様を待たせているもの → 席の用意ができないもの → 連絡できていないもの → 確認するもの */
const RANK: Partial<Record<AttentionKind, number>> = {
	request: 0,
	occupied: 1,
	late: 1,
	overlap: 2,
	unassigned: 2,
	delivery_failed: 3,
	payment: 4,
	correction: 4,
	duplicate: 4,
	unattended: 4,
};
const rankOf = (kind: AttentionKind) => RANK[kind] ?? 5;
const startOf = ({ row, item }: Attention) => row?.startMs ?? item?.createdMs ?? 0;
