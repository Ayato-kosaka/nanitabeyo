/**
 * #2194 台帳の操作を断る理由（正本）。
 *
 * 【設計】文は持たない。code と、画面が文を作るのに要る値だけを返す。
 * 店の画面・客の予約ページ・AI・電話で言い方が違うため、文は出す側が作る。
 * ⚠️ details に客の氏名・電話を入れない（そのままログや応答に出てよいものだけにする）。
 */
import type { MoveProposal, RejectReason, ShortStay } from "../availability";
import type { ReservationAction, ReservationStatus } from "../reservationStatus";
import type { SeatingMove } from "../seating";
import type { LedgerEntity, ReservationPaymentStatus } from "./types";

export type AvailabilityDetails = {
	partySize: number;
	startMs: number;
	endMs: number;
	/** 短い滞在なら入る長さ */
	shortStay: Pick<ShortStay, "durationMinutes" | "endMs"> | null;
};

export type LedgerReasonDetails = Record<RejectReason, AvailabilityDetails> & {
	/** 配席の確定後で、moveProposal の移動を確認すれば受けられる（#2302） */
	moves_unconfirmed: AvailabilityDetails & { moveProposal: MoveProposal };
	/**
	 * 確認した席の移動と、いまの配席が違う。予約は登録していない。
	 * moveProposal は出し直した案（無ければ null）、isOpen は席を移さずに受けられるようになったか
	 */
	moves_changed: AvailabilityDetails & { moveProposal: MoveProposal | null; isOpen: boolean };
	/** 通信が切れている間は、確認があっても席を移さない */
	moves_offline: AvailabilityDetails;
	not_found: { entity: LedgerEntity | "table" | "course" | "seat_type"; id: string };
	already_exists: { entity: LedgerEntity; id: string };
	/** 入力の検査をすり抜けたもの */
	invalid_input: { field: string };
	/** 渡された 1 日ぶんの台帳と、予約の営業日が違う */
	wrong_service_date: { expected: string; actual: string };
	invalid_transition: { action: ReservationAction; status: ReservationStatus };
	before_start: { startMs: number };
	/** 提携サイトが原本の予約 */
	media_owned: Record<string, never>;
	not_editable: { status: ReservationStatus; field: string | null };
	/** 重複した予約の統合でキャンセルした予約。reservationIds は残した予約（分からなければ空）、code はその予約番号（#2405） */
	merged_away: { reservationIds: readonly string[]; code: string | null };
	change_deadline_passed: { deadlineMs: number };
	/** お金が動いている予約は消せない */
	payment_open: { paymentStatus: ReservationPaymentStatus };
	/** キャンセル料をもう受け取っている。返金が先 */
	payment_settled: { paymentStatus: ReservationPaymentStatus };
	/** 返金済み・カードを外した後なので、もう一度カードの登録が要る（警告） */
	payment_released: { paymentStatus: ReservationPaymentStatus };
	table_inactive: { tableIds: readonly string[] };
	table_required: Record<string, never>;
	table_occupied: {
		tableIds: readonly string[];
		reservationIds: readonly string[];
		/** 相手をこう動かせば入る。動かせないときは null */
		suggestion: readonly SeatingMove[] | null;
	};
	table_blocked: { tableIds: readonly string[]; blockIds: readonly string[] };
	over_capacity: { tableIds: readonly string[]; partySize: number; maxParty: number };
	under_min_party: { tableIds: readonly string[]; partySize: number; minParty: number };
	/** つなげて使う組として登録されていない卓 */
	tables_not_joinable: { tableIds: readonly string[] };
	/** 片付けの時間が足りない（警告） */
	turnover_short: { reservationIds: readonly string[] };
	/** 席の種類の希望と違う卓（警告） */
	seat_type_mismatch: { seatTypeId: string; tableIds: readonly string[] };
	not_movable: { reservationIds: readonly string[] };
	/** 案を作ったあとに卓割りが変わった */
	plan_stale: { reservationIds: readonly string[] };
	blocks_reservations: { reservationIds: readonly string[] };
	unassigned_remaining: { reservationIds: readonly string[] };
	open_reservations: { seatedIds: readonly string[]; confirmedIds: readonly string[] };
	day_state: { state: string };
	waitlist_closed: { status: string };
	/** 同じ電話番号の予約が同じ日にもうある（警告） */
	duplicate_guest: { reservationIds: readonly string[] };
	batch_not_found: { batchId: string };
	/** その後に別の人が変えた */
	batch_changed: { items: readonly { entity: LedgerEntity; id: string; fields: readonly string[] }[] };
};
export type LedgerReasonCode = keyof LedgerReasonDetails;

type ReasonOf<C extends LedgerReasonCode> = { [K in C]: { code: K; details: LedgerReasonDetails[K] } }[C];
export type LedgerWarning = ReasonOf<LedgerReasonCode>;
/** canOverride: 店の人が理由を付けて（override）押し直せば通る */
export type LedgerReason = LedgerWarning & { canOverride: boolean };

export const LEDGER_REASON_CODES = [
	"web_closed",
	"party_out_of_range",
	"too_far",
	"closed_day",
	"outside_hours",
	"course_unavailable",
	"course_cutoff",
	"course_sold_out",
	"too_late",
	"arrival_limit",
	"concurrent_limit",
	"early_min_party",
	"private_hire",
	"private_hire_conflict",
	"kept_for_store",
	"no_table_for_party",
	"full",
	"moves_unconfirmed",
	"moves_changed",
	"moves_offline",
	"not_found",
	"already_exists",
	"invalid_input",
	"wrong_service_date",
	"invalid_transition",
	"before_start",
	"media_owned",
	"not_editable",
	"merged_away",
	"change_deadline_passed",
	"payment_open",
	"payment_settled",
	"payment_released",
	"table_inactive",
	"table_required",
	"table_occupied",
	"table_blocked",
	"over_capacity",
	"under_min_party",
	"tables_not_joinable",
	"turnover_short",
	"seat_type_mismatch",
	"not_movable",
	"plan_stale",
	"blocks_reservations",
	"unassigned_remaining",
	"open_reservations",
	"day_state",
	"waitlist_closed",
	"duplicate_guest",
	"batch_not_found",
	"batch_changed",
] as const satisfies readonly LedgerReasonCode[];

// 理由を足したのに一覧へ足し忘れたら、ここで型検査が落ちる（一覧は API のエラーの一覧にもなる）
type Missing = Exclude<LedgerReasonCode, (typeof LEDGER_REASON_CODES)[number]>;
const assertComplete: [Missing] extends [never] ? true : Missing = true;
void assertComplete;

/** decide の中だけで使う。断るときに投げ、入口で受けて返り値にする */
export class LedgerRejection extends Error {
	constructor(readonly reason: LedgerReason) {
		super(reason.code);
	}
}
export function reject<C extends LedgerReasonCode>(
	code: C,
	details: LedgerReasonDetails[C],
	canOverride = false,
): never {
	throw new LedgerRejection({ code, details, canOverride } as unknown as LedgerReason);
}
