/**
 * #2194 店向け・予約の口が返すエラーの一覧（正本）。
 *
 * 【設計】
 * - 返事はどれも `{ code, message, details }`。画面は code で文を選び、message は出さない（開発者向け）。
 * - 大文字の code は «口そのもの» の失敗（鍵・権限・入力）。小文字は台帳の規則が断った理由で、
 *   `shared/domain/ledger/reasons.ts` が正。同じ理由を 2 つの名前で呼ばない。
 * - message と details に、客の氏名・連絡先・メモを入れない（ログに残る）。
 */
import type { LedgerReason, LedgerReasonCode } from "../domain/ledger/reasons";
import { LEDGER_REASON_CODES } from "../domain/ledger/reasons";
import { MERGE_CODES } from "../domain/ledger/merge";

/** code → HTTP の番号。足すときはここへ 1 行足す */
export const API_ERROR_STATUS = {
	// 入力の形
	VALIDATION_ERROR: 400,
	DEVICE_CODE_INVALID: 400,
	SECOND_FACTOR_CODE_INVALID: 400,
	// 鍵が無い・切れた・止められた
	UNAUTHENTICATED: 401,
	BUSINESS_SESSION_EXPIRED: 401,
	DEVICE_REVOKED: 401,
	STAFF_PIN_REQUIRED: 401,
	// 誰かは分かったが、してはいけない
	PERMISSION_DENIED: 403,
	BUSINESS_ANONYMOUS_NOT_ALLOWED: 403,
	ORGANIZATION_SUSPENDED: 403,
	SECOND_FACTOR_REQUIRED: 403,
	STEP_UP_REQUIRED: 403,
	// 無い。属していない店・他店の予約もこれで返す（あることを教えない）
	NOT_FOUND: 404,
	REFERENCE_NOT_FOUND: 404,
	STORE_NOT_FOUND: 404,
	ORGANIZATION_NOT_FOUND: 404,
	RESTAURANT_NOT_FOUND: 404,
	RESERVATION_NOT_FOUND: 404,
	STAFF_NOT_FOUND: 404,
	DEVICE_NOT_FOUND: 404,
	TIME_ZONE_NOT_FOUND: 404,
	// 今の状態では受けられない
	ALREADY_EXISTS: 409,
	TRY_AGAIN: 409,
	TIME_OVERLAP: 409,
	TABLE_OVERLAP: 409,
	TABLE_NAME_TAKEN: 409,
	SEAT_TYPE_NAME_TAKEN: 409,
	SLUG_TAKEN: 409,
	STORE_CLOSED: 409,
	STORE_NOT_VERIFIED: 409,
	STORE_ALREADY_VERIFIED: 409,
	STORE_ALREADY_REGISTERED: 409,
	STEP_UP_NOT_APPLICABLE: 409,
	SECOND_FACTOR_SETUP_REQUIRED: 409,
	/** 同じ鍵で、前と違う中身が届いた */
	IDEMPOTENCY_KEY_REUSED: 409,
	/** 予約の変更で、同意したキャンセル料の上限を越える。もう一度同意が要る */
	NEW_CONSENT_REQUIRED: 409,
	/** 客に見せたキャンセル料より高くなっていた。見せ直してから、もう一度押してもらう */
	FEE_CHANGED: 409,
	// 形は正しいが、規則に合わない
	PIN_LENGTH: 422,
	PIN_TOO_SIMPLE: 422,
	STAFF_PIN_WRONG: 422,
	// 回数の上限
	TOO_MANY_REQUESTS: 429,
	TOO_MANY_ATTEMPTS: 429,
	STAFF_PIN_BLOCKED: 429,
	// 設定が無い・相手が落ちている・止めている
	NOT_CONFIGURED: 503,
	SERVICE_UNAVAILABLE: 503,
	SERVICE_MAINTENANCE: 503,
	INTERNAL_ERROR: 500,
} as const satisfies Record<string, number>;
export type ApiErrorCode = keyof typeof API_ERROR_STATUS;

/** `mutations` の結果の code。台帳の断る理由と、合わせ方の結果に、送る列そのものの 2 つを足したもの */
export const MUTATION_CODES = [...new Set([...LEDGER_REASON_CODES, ...MERGE_CODES, "forbidden", "id_reused"] as const)];
export type MutationCode = (typeof MUTATION_CODES)[number];

export type ErrorCode = ApiErrorCode | LedgerReasonCode;
export type ErrorBody<C extends string = ErrorCode> = {
	code: C;
	message: string;
	details?: Readonly<Record<string, unknown>>;
};
export const isApiErrorCode = (code: unknown): code is ApiErrorCode =>
	typeof code === "string" && Object.prototype.hasOwnProperty.call(API_ERROR_STATUS, code);

const NOT_FOUND_REASONS: ReadonlySet<LedgerReasonCode> = new Set(["not_found", "batch_not_found"]);
/** 台帳が断った理由を、店向けの口の返事にする。画面は mutations の断りと同じ文を出せる */
export function ledgerError(reason: LedgerReason): { status: number; body: ErrorBody<LedgerReasonCode> } {
	const { code, details, canOverride } = reason;
	const status = NOT_FOUND_REASONS.has(code) ? 404 : code === "invalid_input" ? 422 : 409;
	return { status, body: { code, message: code, details: { ...details, canOverride } } };
}

/** 客に見せてよい理由。ほかは «受けられません» にまとめる */
export const GUEST_REASONS = [
	"full",
	"web_closed",
	"party_out_of_range",
	"too_far",
	"too_late",
	"closed_day",
	"outside_hours",
	"course_unavailable",
	"course_cutoff",
	"course_sold_out",
	"no_table_for_party",
	"change_deadline_passed",
	"invalid_transition",
	"unavailable",
] as const;
export type GuestReason = (typeof GUEST_REASONS)[number];
/** 店の中の事情は «満席» と言う。貸切・人手の上限・店のための取り置きを客に教えない */
const SHOWN_AS_FULL: ReadonlySet<LedgerReasonCode> = new Set([
	"arrival_limit",
	"concurrent_limit",
	"early_min_party",
	"private_hire",
	"private_hire_conflict",
	"kept_for_store",
	"table_occupied",
	"table_blocked",
]);
/** 客の口では details を返さない（ほかの予約の ID や卓の番号が入っている） */
export function guestReasonOf(code: LedgerReasonCode): GuestReason {
	if (SHOWN_AS_FULL.has(code)) return "full";
	return GUEST_REASONS.find((reason) => reason === code) ?? "unavailable";
}
