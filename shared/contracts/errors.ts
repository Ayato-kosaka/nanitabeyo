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
	/** ログインしていないお客様の予約・キャンセル待ちに、メールアドレスが無い。加えれば受け付ける */
	GUEST_EMAIL_REQUIRED: 400,
	DEVICE_CODE_INVALID: 400,
	SECOND_FACTOR_CODE_INVALID: 400,
	// 鍵が無い・切れた・止められた
	UNAUTHENTICATED: 401,
	BUSINESS_SESSION_EXPIRED: 401,
	/** 本人か管理者が止めたログイン。画面は、端末に保存した台帳も消す */
	BUSINESS_SESSION_REVOKED: 401,
	DEVICE_REVOKED: 401,
	STAFF_PIN_REQUIRED: 401,
	// 誰かは分かったが、してはいけない
	PERMISSION_DENIED: 403,
	/** 台帳の埋め込みを許していないサイトの中で開かれた */
	EMBED_SITE_NOT_ALLOWED: 403,
	BUSINESS_ANONYMOUS_NOT_ALLOWED: 403,
	ORGANIZATION_SUSPENDED: 403,
	/** 自分に無い権限は、人に渡せない */
	ROLE_NOT_ASSIGNABLE: 403,
	/** 自分より強い人の役割・停止は変えられない */
	MEMBER_NOT_EDITABLE: 403,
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
	MEMBER_NOT_FOUND: 404,
	INVITATION_NOT_FOUND: 404,
	STORE_GROUP_NOT_FOUND: 404,
	DEVICE_NOT_FOUND: 404,
	GUEST_NOT_FOUND: 404,
	CHANNEL_NOT_CONNECTED: 404,
	TIME_ZONE_NOT_FOUND: 404,
	OWNER_TRANSFER_NOT_FOUND: 404,
	SUPPORT_THREAD_NOT_FOUND: 404,
	AI_CONNECTION_NOT_FOUND: 404,
	/** 接続の要求が期限切れ・回答済み。AI サービスの画面から、接続をはじめから行う */
	AI_REQUEST_NOT_FOUND: 404,
	ALERT_RECIPIENT_NOT_FOUND: 404,
	// 今の状態では受けられない
	ALREADY_EXISTS: 409,
	/** 接続キーは、入れ替え用も含めて 2 つまで */
	API_KEY_LIMIT: 409,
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
	/** 開いてから今までに、ほかの人が同じ所を直した。読み直してから、もう一度直してもらう */
	EDITED_BY_OTHERS: 409,
	/** 確認の画面を開いた後に、登録済みの内容が変わった。もう一度確認する */
	IMPORT_PLAN_CHANGED: 409,
	/** この店舗の別の取り込み・取り消しを実行している */
	IMPORT_RUNNING: 409,
	/** 練習用の店舗では使えない */
	STORE_IS_PRACTICE: 409,
	/** 実行していない・14 日を過ぎた・取り消し済み */
	IMPORT_NOT_REVERTIBLE: 409,
	/** 休みにする日に、もう受けた予約がある。件数を見せてから、もう一度押してもらう */
	RESERVATIONS_AFFECTED: 409,
	/** 公開できる条件がそろっていない。details.missing に足りないもの */
	NOT_READY_TO_PUBLISH: 409,
	CHANGE_REQUEST_PENDING: 409,
	VERIFICATION_NOT_PENDING: 409,
	/** 同じ店の持ち主を、いま運営が確かめている */
	OWNERSHIP_IN_DISPUTE: 409,
	STEP_UP_NOT_APPLICABLE: 409,
	/** 店舗ページと結び付いていない店舗（練習用・申請中）。料理と写真を登録できない */
	STORE_NOT_LINKED: 409,
	/** 同じ名前の見出しがある */
	SECTION_NAME_TAKEN: 409,
	/** 投稿者がほかの料理を選択した投稿。店舗は変更できない */
	LINKED_BY_AUTHOR: 409,
	/** 同じ ID のコースが登録済みで、その後に変更されている（応答を受信できなかった登録の送信し直し） */
	ALREADY_REGISTERED: 409,
	/** 予約に使われているコースは消せない。止めるだけにする */
	COURSE_IN_USE: 409,
	SECOND_FACTOR_SETUP_REQUIRED: 409,
	/** 動けるオーナーが 1 人もいなくなる */
	LAST_OWNER: 409,
	/** 自分の役割・停止は自分では変えられない */
	CANNOT_CHANGE_SELF: 409,
	/** オーナーの移譲が 1 件進んでいる。先に取り消すか、成立を待つ */
	OWNER_TRANSFER_PENDING: 409,
	/** 移譲の相手が、いま利用できるメンバーではない */
	OWNER_TRANSFER_TARGET: 409,
	/** 当社の手続きは、申請した運営とは別の運営が確認する */
	OTHER_OPERATOR_REQUIRED: 409,
	/** 一般向けアプリの退会。会社の唯一のオーナーなので、先に移譲か解約が要る */
	BUSINESS_OWNER_TRANSFER_REQUIRED: 409,
	/** オーナーが代わったばかりの間は、受取口座を変更できない。details.until に解除の日時 */
	PAYOUT_LOCKED: 409,
	MEMBER_ALREADY_EXISTS: 409,
	MEMBER_SUSPENDED: 409,
	/** ほかの会社にも入っている人の二段階は、1 つの会社の判断では外せない */
	MEMBER_IN_OTHER_ORGANIZATION: 409,
	INVITATION_ALREADY_SENT: 409,
	INVITATION_EXPIRED: 409,
	INVITATION_REVOKED: 409,
	INVITATION_USED: 409,
	/** 役割か招待が付いているまとまりは消せない（消すと、その人たちが店に入れなくなる） */
	STORE_GROUP_IN_USE: 409,
	/** これからの予約がある客の情報は消せない。先に予約を取り消す */
	GUEST_HAS_UPCOMING: 409,
	CHANNEL_ALREADY_CONNECTED: 409,
	/** 仮押さえの期限が切れて、席を手放した。空きを見直してもらう */
	HOLD_EXPIRED: 409,
	/** 同じ人・同じ相手からの予約が多すぎる（席をまとめて押さえる荒らしへの備え）。店へ電話してもらう */
	GUEST_LIMIT_REACHED: 409,
	BROADCAST_LIMIT_REACHED: 409,
	/** 同じ鍵で、前と違う中身が届いた */
	IDEMPOTENCY_KEY_REUSED: 409,
	/** 予約の変更で、同意したキャンセル料の上限を越える。もう一度同意が要る */
	NEW_CONSENT_REQUIRED: 409,
	/** 客に見せたキャンセル料より高くなっていた。見せ直してから、もう一度押してもらう */
	FEE_CHANGED: 409,
	/** 見せたカードの決まりが、店の変更で古くなった。見せ直してから、もう一度押してもらう */
	TERMS_CHANGED: 409,
	/** このクーポンは、この予約では使えない。details.reason に理由（shared/domain/coupon.ts）。予約はまだ確定していない */
	COUPON_NOT_USABLE: 409,
	/** もう予約に付いているクーポンの条件は変えられない。写して新しく作る */
	COUPON_IN_USE: 409,
	/** 投稿の募集の状態が、操作できる状態ではない（ほかの人が先に進めた） */
	CAMPAIGN_NOT_IN_STATE: 409,
	/** 同じ店舗の募集と期間が重なる */
	CAMPAIGN_OVERLAPS: 409,
	/** 支払う前に、募集の期間が残り少なくなった */
	CAMPAIGN_PERIOD_PASSED: 409,
	/** お金の状態が、押したときと変わっていた（もう請求した・免除した・返した） */
	PAYMENT_STATE_CHANGED: 409,
	/** 前の請求が決済会社の返事待ち */
	PAYMENT_IN_PROGRESS: 409,
	/** 受取口座がまだ無い・使えない */
	PAYMENT_ACCOUNT_NOT_READY: 409,
	/** 受取口座の接続が切れていて、決済会社に頼めない */
	PAYMENT_ACCOUNT_DISCONNECTED: 409,
	// 形は正しいが、規則に合わない
	/** クーポンの条件が規則に合わない（景品の上限など）。details.problems に全部入る */
	COUPON_INVALID: 422,
	/** 募集の期間が規則に合わない。details.problem に理由（shared/domain/ads/campaign.ts） */
	CAMPAIGN_PERIOD_INVALID: 422,
	/** 予算が範囲の外。details.minimum と details.maximum */
	CAMPAIGN_BUDGET_INVALID: 422,
	/** 案内文に、評価や文言の指定がある。details.demands に種類 */
	CAMPAIGN_HAS_DEMANDS: 422,
	PIN_LENGTH: 422,
	PIN_TOO_SIMPLE: 422,
	STAFF_PIN_WRONG: 422,
	/** 料理の種類が未設定の料理は公開できない。details.itemIds に対象の料理 */
	MENU_NEEDS_CATEGORY: 422,
	/** 料理と投稿の種類が異なる場合は、関連付けできない */
	CATEGORY_MISMATCH: 422,
	/** 登録できない動画。details.reason に理由（MENU_VIDEO_PROBLEMS） */
	MENU_VIDEO_INVALID: 422,
	/** 料理・写真などの数の上限 */
	TOO_MANY_ROWS: 422,
	/** 画像として読めない（壊れている・画像ではない） */
	IMAGE_UNREADABLE: 422,
	IMAGE_TOO_LARGE: 422,
	/** 運営が掲載を停止した店舗の写真。停止が解除されるまで公開できない */
	PHOTO_STOPPED: 422,
	/** 録音として読めない・長すぎる */
	RECORDING_UNREADABLE: 422,
	RECORDING_TOO_LARGE: 422,
	/** SNS のアカウント名・URL として読めない */
	SOCIAL_ACCOUNT_INVALID: 422,
	/** 取り込めない投稿。details.reason に理由（運営が掲載を停止した投稿は stopped） */
	VIDEO_NOT_SUPPORTED: 422,
	/** 投稿が削除されているか、非公開になっている */
	VIDEO_UNAVAILABLE: 422,
	/** 料理の種類が決まっていない写真・動画。どの種類の料理として表示するかが決まらない */
	DISH_CATEGORY_REQUIRED: 422,
	/** 店からの質問への答えが足りない・違う。details.problems に全部入る */
	ANSWERS_INVALID: 422,
	GUEST_NAME_MISMATCH: 422,
	ORGANIZATION_NAME_MISMATCH: 422,
	/** 必ず送る通知の、受け取る宛先が無くなる。details.events に種類 */
	ALERT_UNREACHABLE: 422,
	/** 必ず送る通知は停止できない */
	ALERT_FIXED: 422,
	/** 差し込みの抜け・使えない差し込み。details.problems に全部入る */
	MESSAGE_TEXT_INVALID: 422,
	/** 1 件にまとめられない予約（もう来店した・お金が動いている） */
	RESERVATION_NOT_MERGEABLE: 409,
	/** この予約の状態では送る知らせが無い（着席した・もう過ぎた） */
	MESSAGE_NOT_SENDABLE: 422,
	MESSAGE_NO_CONTACT: 422,
	/** テスト送信を、送信サービスが受け付けなかった。details.reason に理由（shared/contracts/messaging.ts の MESSAGE_ERRORS） */
	MESSAGE_REFUSED: 422,
	/** テスト送信の 1 日の上限 */
	MESSAGE_TEST_LIMIT_REACHED: 429,
	/** ほかの端末か送り直しで、通話が先へ進んでいた。いまの会話を読み直す */
	VOICE_CALL_MOVED_ON: 409,
	/** 音声モデルを使ってよい量（1 日の件数・1 か月の分数と費用）の上限 */
	VOICE_LIMIT_REACHED: 409,
	/** つなぎ先が店の公開番号と同じ。電話が AI に戻り続ける */
	VOICE_TRANSFER_LOOP: 422,
	/** 店の確認の番号が違う。details.attemptsLeft に残りの回数 */
	VERIFICATION_CODE_WRONG: 422,
	VERIFICATION_CODE_EXPIRED: 422,
	/** その確かめ方が使えない（店の電話を持っていない・携帯の番号でないなど） */
	VERIFICATION_METHOD_UNAVAILABLE: 422,
	/** 電話をかけてよい時間の外 */
	OUTSIDE_CALL_HOURS: 422,
	/** 公式サイトに目印が見つからない */
	WEBSITE_MARK_NOT_FOUND: 422,
	/** 画像か PDF ではない・大きすぎる */
	DOCUMENT_NOT_ACCEPTED: 422,
	HOURS_INVALID: 422,
	/** 地図の場所が無いと、新しい店を作れない */
	LOCATION_REQUIRED: 422,
	/** 正しい店名が書かれていない報告を認めるときは、店舗が店名を入力する */
	REPORT_NAME_REQUIRED: 422,
	/** 口コミと投稿は、運営の画面から削除できない */
	CONTENT_NOT_REMOVABLE: 422,
	/** 過ぎた日の休み・特別な日は入れられない */
	DATE_IN_PAST: 422,
	/** カードの決まりの書き間違い。details.problems に全部入る */
	PAYMENT_POLICY_INVALID: 422,
	/** 利用料の契約の日付・料金の版・通貨・選択した項目が合わない */
	BILLING_CONTRACT_INVALID: 422,
	/** 請求・返金できる額を外れている。details.minMinor・maxMinor */
	AMOUNT_OUT_OF_RANGE: 422,
	/** 来店の予定日から日がたちすぎて、もう請求できない */
	FEE_CLAIM_EXPIRED: 422,
	/** 書き出す行が多すぎる。期間を短くする */
	EXPORT_TOO_LARGE: 422,
	/** 取り込むファイルを読めない。details.reason は shared/domain/import の ReadError */
	IMPORT_FILE_NOT_ACCEPTED: 422,
	/** 必要な列が割り当てられていない・店舗が選んでいない行が残っている */
	IMPORT_NOT_READY: 422,
	// 回数の上限
	TOO_MANY_REQUESTS: 429,
	TOO_MANY_ATTEMPTS: 429,
	STAFF_PIN_BLOCKED: 429,
	/** 同じ招待は 1 日 5 通まで */
	INVITATION_SEND_LIMIT: 429,
	// 設定が無い・相手が落ちている・止めている
	NOT_CONFIGURED: 503,
	SERVICE_UNAVAILABLE: 503,
	/** 連携先（サイトコントローラー）と通信できない */
	CHANNEL_UNREACHABLE: 503,
	SERVICE_MAINTENANCE: 503,
	INTERNAL_ERROR: 500,
} as const satisfies Record<string, number>;
export type ApiErrorCode = keyof typeof API_ERROR_STATUS;

/** `mutations` の結果の code。台帳の断る理由と、合わせ方の結果に、送る列そのものの 3 つを足したもの */
export const MUTATION_CODES = [
	...new Set([...LEDGER_REASON_CODES, ...MERGE_CODES, "forbidden", "id_reused", "unsupported_version"] as const),
];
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
