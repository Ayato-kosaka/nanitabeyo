import type { InboxEntry, InboxReservation } from "@shared/contracts/inbox";
import { CALLBACK } from "@shared/domain/ledger/settled";
import {
	INBOX_NOTICE_KINDS,
	type InboxItem,
	type InboxKind,
	type LedgerState,
	type Reservation,
} from "@shared/domain/ledger/types";

/** 上から順に出す。待たせている人がいるもの → 放っておくと困るもの → 知らせだけのもの */
export const SECTIONS = {
	reply: ["request"],
	check: [
		"delivery_failed",
		"overlap",
		"duplicate",
		"correction",
		"payment",
		"offline_conflict",
		"voice",
		"risk",
		"unattended",
		"freeze_confirm",
		"web_guard",
		"pos_match",
		"ai_proposal",
	],
	news: INBOX_NOTICE_KINDS,
} as const satisfies Record<string, readonly InboxKind[]>;
export type SectionKey = keyof typeof SECTIONS;
/** 台帳の状態から分かるもの。受信した項目（InboxKind）と合わせて «要対応» と呼ぶ */
export type LedgerAttention = "late" | "occupied" | "unassigned" | "reseated";
/** 受信した項目のうち、行うことが違うため、種別を分けて表示するもの */
type SplitKind = "blocked" | "unregistered" | "call_guest";
export type AttentionKind = InboxKind | LedgerAttention | SplitKind;

/**
 * 画面に出す種別。同じ kind でも、payload.code によって店舗が行うことが違う。
 * «席の重複» は、同じ卓の時間が重なるものだけを指す。空席が無く卓が決まらない予約は «未配席» とする
 */
export function kindOf({ kind, payload }: Pick<InboxItem, "kind" | "payload">): AttentionKind {
	const { code } = payload;
	if (code === "unassigned" || code === "seated_without_table") return "unassigned";
	if (code === "table_blocked") return "blocked";
	if (code === "channel_unreadable" || (code === "channel_rejected" && !payload.isCancelled)) return "unregistered";
	// #2267 メールアドレスの登録が無く、店舗が電話で連絡する。送信していないため «未達» とは表示しない
	if (code === "call_guest" && payload.reason === "no_contact") return "call_guest";
	// #2368 «折り返し連絡» として受けた予約。通知は送信していない
	if (code === CALLBACK) return "call_guest";
	return kind;
}
/** お客様に電話で連絡する種別 */
export const isCallKind = (kind: AttentionKind | undefined) => kind === "delivery_failed" || kind === "call_guest";
/** お客様に電話で連絡する項目。メールは未達でも、アプリ内通知で知らせている場合（check_contact）は含まない */
export const isCallItem = (item: Pick<InboxItem, "kind" | "payload">) =>
	isCallKind(kindOf(item)) && item.payload.code !== "check_contact";

/** 着席中の組。席の重複では、この組を動かさずに相手の卓を変更する */
export const isInHouse = ({ status }: Pick<InboxReservation, "status">): boolean =>
	status === "seated" || status === "paid";
/** 席の重複の相手。同じ卓の組のうち、着席中の組を先に選ぶ */
export function clashOf({
	reservation,
	others,
}: Pick<InboxEntry, "reservation" | "others">): { other: InboxReservation; table: string } | null {
	const tableOf = (other: InboxReservation) => other.tables.find((name) => reservation?.tables.includes(name));
	const same = others.filter((other) => tableOf(other));
	const other =
		same.find(isInHouse) ?? same.find(({ status }) => ["hold", "requested", "confirmed"].includes(status)) ?? same[0];
	return other ? { other, table: tableOf(other)! } : null;
}

export const SECTION_KEYS = Object.keys(SECTIONS) as SectionKey[];

export const idsIn = (payload: InboxItem["payload"], key: string): readonly string[] => {
	const value = payload[key];
	return Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : [];
};

function reservationOf(state: LedgerState, row: Reservation): InboxReservation {
	return {
		id: row.id,
		code: row.code,
		status: row.status,
		lockNo: row.lockNo,
		serviceDate: row.serviceDate,
		startMs: row.startMs,
		partySize: row.partySize,
		source: row.source,
		sourceMedia: row.sourceMedia,
		guestName: row.guestName,
		guestId: row.guestId,
		guestPhoneE164: row.guestPhoneE164,
		guestRequest: row.guestRequest,
		allergies: row.allergies,
		occasion: row.occasion,
		tables: (state.seats[row.id] ?? []).map((seat) => state.tables[seat.tableId]?.name ?? ""),
		courses: (state.courseLines[row.id] ?? []).map((line) => line.name),
		requestExpiresMs: row.requestExpiresMs,
	};
}

/** 切れている間とお試しの店では、端末にある «その日の台帳» から組み立てる。ほかの日の予約は中身が空になる */
export function entryFromLedger(state: LedgerState, item: InboxItem): InboxEntry {
	const find = (id: string) => {
		const row = state.reservations[id];
		return row ? [reservationOf(state, row)] : [];
	};
	return {
		...item,
		assignee: null,
		reservation: find(item.reservationId ?? "")[0] ?? null,
		others: idsIn(item.payload, "reservationIds")
			.filter((id) => id !== item.reservationId)
			.flatMap(find),
		waiting: idsIn(item.payload, "waitlistIds").flatMap((id) => {
			const row = state.waitlist[id];
			return row ? [{ ...row, id }] : [];
		}),
	};
}
export const entriesFromLedger = (
	state: LedgerState,
	status: InboxItem["status"],
	kinds: readonly InboxKind[] | null,
): InboxEntry[] =>
	Object.values(state.inbox)
		.filter((item) => item.status === status && (kinds === null || kinds.includes(item.kind)))
		.sort((a, b) =>
			status === "done"
				? (b.handledMs ?? 0) - (a.handledMs ?? 0)
				: b.createdMs - a.createdMs || a.id.localeCompare(b.id),
		)
		.map((item) => entryFromLedger(state, item));

/** 答えを待つ間に、この端末かほかの端末で押された分を重ねる。押した日の写しにだけ先に出るので、両方を見る */
export function withLocal(entry: InboxEntry, states: readonly LedgerState[]): InboxEntry {
	const item = states.map((state) => state.inbox[entry.id]).find((local) => local && local.status !== entry.status);
	const holder = states.find((state) => state.reservations[entry.reservationId ?? ""]);
	return {
		...entry,
		// 相手の組が着席・退店したことも、読み直しを待たずに反映する
		others: entry.others.map((other) => {
			const state = states.find((one) => one.reservations[other.id]);
			return state
				? {
						...reservationOf(state, state.reservations[other.id]!),
						guestId: other.guestId,
						guestRequest: other.guestRequest,
						allergies: other.allergies,
					}
				: other;
		}),
		...(item && {
			status: item.status,
			handledBy: item.handledBy,
			handledName: item.handledName,
			handledMs: item.handledMs,
		}),
		reservation:
			holder && entry.reservation
				? {
						...reservationOf(holder, holder.reservations[entry.reservationId!]!),
						guestId: entry.reservation.guestId,
						guestRequest: entry.reservation.guestRequest,
						allergies: entry.reservation.allergies,
					}
				: entry.reservation,
	};
}
