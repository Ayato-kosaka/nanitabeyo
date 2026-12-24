/**
 * #2194 POS（会計・注文のシステム）との連携の API（`/v1/partner`）の、要求と応答の形（正本）。
 *
 * 【設計】
 * - ここは社外の開発者が読む形なので、店向けの API（camelCase・ミリ秒）と分ける。項目は snake_case、
 *   時刻は RFC 3339（オフセットつき）、金額は通貨の最小単位の整数。
 * - 公開する文書（docs/api/partner-pos.openapi.json）はこのファイルから作る。`.describe()` がそのまま説明文になる。
 * - 同じ版の中では項目を足すだけにする。知らない項目と知らない列挙値は無視してもらう。
 */
import { z } from "zod";
import { PARTNER_SCOPES } from "../domain/partnerScopes";
import { TICKET_REVIEWS, TICKET_STATUSES } from "../domain/partnerTicket";
import { RESERVATION_STATUSES } from "../domain/reservationStatus";

// ---- 共通の部品 ----

const instant = () => z.string().datetime({ offset: true });
export const posIdSchema = z
	.string()
	.min(1)
	.max(100)
	.regex(/^[A-Za-z0-9_.:-]+$/)
	.describe("POS 側の ID。台帳は意味を読まない");
export const moneySchema = z.object({
	amount: z.number().int().describe("税込みの金額。通貨の最小単位の整数"),
	currency: z.string().regex(/^[A-Z]{3}$/),
});
/** 削除した予約は «無い» として扱うので、外には出さない */
export const PARTNER_RESERVATION_STATUSES = RESERVATION_STATUSES.filter(
	(status): status is Exclude<(typeof RESERVATION_STATUSES)[number], "deleted"> => status !== "deleted",
) as [PartnerReservationStatus, ...PartnerReservationStatus[]];
export type PartnerReservationStatus = Exclude<(typeof RESERVATION_STATUSES)[number], "deleted">;
const statusSchema = z.enum(PARTNER_RESERVATION_STATUSES);

// ---- 接続 ----

export const partnerConnectionSchema = z.object({
	id: z.string().uuid().describe("接続の ID。Webhook の connection_id と同じ"),
	environment: z.enum(["test", "live"]).describe("test は練習用の店舗。架空のデータだけが入る"),
	store: z.object({ id: z.string().uuid(), name: z.string(), timezone: z.string() }),
	scopes: z.array(z.enum(PARTNER_SCOPES)).describe("このキーで利用できる範囲"),
	unmapped_pos_tables: z.number().int().describe("台帳の卓と対応づいていない POS の卓の数。0 でなければ店舗に知らせる"),
	server_time: instant().describe("台帳の時計。5 分以上ずれていると、署名の確認に失敗する"),
});
export type PartnerConnection = z.output<typeof partnerConnectionSchema>;

// ---- 予約 ----

export const partnerReservationSummarySchema = z.object({
	id: z.string().uuid(),
	starts_at: instant(),
	party_size: z.number().int(),
	guest_name: z.string().nullable().describe("店舗の設定で、名前を出さないときは null"),
	status: statusSchema,
});
export type PartnerReservationSummary = z.output<typeof partnerReservationSummarySchema>;

export const partnerReservationSchema = z.object({
	id: z.string().uuid(),
	version: z.number().int().describe("変わるたびに増える。手元より小さい版は捨てる"),
	code: z.string().describe("口頭で伝えられる短い予約番号"),
	status: statusSchema,
	service_date: z.string().describe("営業日（YYYY-MM-DD）。深夜の来店は前日の営業日に入る"),
	starts_at: instant(),
	ends_at: instant(),
	party_size: z.number().int(),
	tables: z.array(
		z.object({
			id: z.string().uuid(),
			name: z.string(),
			pos_table_ids: z.array(posIdSchema).describe("対応する POS の卓"),
		}),
	),
	courses: z.array(z.object({ name: z.string(), quantity: z.number().int() })),
	prepaid: moneySchema.nullable().describe("事前決済・予約金として受け取り済みの額。会計で差し引く"),
	guest: z
		.object({
			name: z.string().nullable().optional(),
			phone: z.string().nullable().optional().describe("guest.phone:read があるときだけ"),
			notes: z.string().nullable().optional().describe("guest.notes:read があるときだけ"),
			allergies: z.array(z.string()).optional().describe("guest.notes:read があるときだけ"),
		})
		.describe("許可されていない項目は、項目ごと出ない"),
	pos_ticket_ids: z.array(posIdSchema).describe("この予約に対応づいた POS の伝票"),
	updated_at: instant(),
});
export type PartnerReservation = z.output<typeof partnerReservationSchema>;

const listParam = z.string().transform((value) => value.split(",").filter(Boolean));
export const partnerReservationsQuery = z
	.object({
		service_date: z
			.string()
			.regex(/^\d{4}-\d{2}-\d{2}$/)
			.optional()
			.describe("営業日。省くと今日"),
		pos_table_id: posIdSchema.optional().describe("この POS の卓に対応する卓の予約だけ"),
		status: listParam
			.pipe(z.array(statusSchema).min(1))
			.optional()
			.describe("カンマ区切り。省くと confirmed,seated,paid"),
		q: z.string().trim().min(2).max(50).optional().describe("名前・予約番号・電話番号の末尾 4 桁"),
		cursor: z.string().max(200).optional(),
		limit: z.coerce.number().int().min(1).max(100).default(50),
	})
	.strict();
export type PartnerReservationsQuery = z.output<typeof partnerReservationsQuery>;
export const partnerReservationListSchema = z.object({
	data: z.array(partnerReservationSchema).describe("開始時刻の順"),
	next_cursor: z.string().nullable(),
});
export type PartnerReservationList = z.output<typeof partnerReservationListSchema>;

// ---- 卓 ----

export const TABLE_STATES = ["vacant", "occupied", "paid", "blocked"] as const;
export const partnerTableSchema = z.object({
	id: z.string().uuid(),
	name: z.string(),
	area: z.string().nullable(),
	min_party: z.number().int(),
	max_party: z.number().int(),
	pos_table_ids: z.array(posIdSchema),
	state: z.enum(TABLE_STATES).describe("vacant 空席 / occupied 来店中 / paid 会計済みで退店前 / blocked 使用停止"),
	current_reservation: partnerReservationSummarySchema.nullable(),
	next_reservation: partnerReservationSummarySchema
		.nullable()
		.describe("店舗が決めた時間より先の予約と、開始から決めた時間を過ぎた予約は出ない。POS 側で計算しない"),
});
export type PartnerTable = z.output<typeof partnerTableSchema>;
export const partnerTableListSchema = z.object({ data: z.array(partnerTableSchema) });
export type PartnerTableList = z.output<typeof partnerTableListSchema>;

export const partnerPosTablesInput = z.object({
	tables: z
		.array(
			z.object({
				pos_table_id: posIdSchema,
				name: z.string().trim().min(1).max(100),
				area: z.string().trim().max(100).nullish(),
				capacity: z.number().int().min(0).max(1000).nullish(),
			}),
		)
		.max(500)
		.refine((tables) => new Set(tables.map((table) => table.pos_table_id)).size === tables.length, "duplicated_id"),
});
export type PartnerPosTablesInput = z.output<typeof partnerPosTablesInput>;
export const partnerPosTablesSchema = z.object({
	data: z.array(
		z.object({
			pos_table_id: posIdSchema,
			mapping: z.enum(["auto", "manual", "unmapped"]).describe("unmapped は、店舗が台帳の画面で選ぶ"),
			table_id: z.string().uuid().nullable(),
		}),
	),
});
export type PartnerPosTables = z.output<typeof partnerPosTablesSchema>;

// ---- 伝票 ----

const partnerCheckSchema = z.object({
	pos_check_id: posIdSchema,
	status: z.enum(["open", "paid", "void"]),
	total: moneySchema.nullish(),
});
export const partnerTicketInput = z.object({
	sequence: z
		.number()
		.int()
		.min(1)
		.max(Number.MAX_SAFE_INTEGER)
		.describe("同じ伝票の中で増える数。変更時刻のミリ秒でもよい。古い番号は無視される"),
	occurred_at: instant().describe("店舗で操作した時刻（送信した時刻ではない）"),
	opened_at: instant().nullish().describe("伝票を開いた時刻。来店の通知が届いていなくても、来店の時刻が正しく残る"),
	status: z.enum(TICKET_STATUSES).describe("open 来店中 / paid 会計済み / closed 退店 / void 取消"),
	pos_table_ids: z.array(posIdSchema).min(1).max(20),
	party_size: z.number().int().min(1).max(999).nullish().describe("省くと変えない"),
	reservation_id: z
		.string()
		.uuid()
		.nullable()
		.optional()
		.describe("POS で予約を選んだときに入れる。省くと台帳が卓と時刻から探す。null は予約なしの来店"),
	checks: z.array(partnerCheckSchema).max(100).optional().describe("会計。分割会計は並べる。省くと変えない"),
	actor: z
		.object({ id: z.string().max(100).nullish(), name: z.string().trim().max(50).nullish() })
		.nullish()
		.describe("操作したスタッフ。台帳の変更履歴に名前が残る"),
	device_id: z.string().max(100).nullish(),
});
export type PartnerTicketInput = z.output<typeof partnerTicketInput>;
export const partnerTicketResultSchema = z.object({
	outcome: z
		.enum(["applied", "duplicate", "stale", "needs_review"])
		.describe("needs_review は、受け取ったうえで店舗の確認が必要なもの。POS の操作は続けてよい"),
	reviews: z.array(z.enum(TICKET_REVIEWS)),
	reservation: partnerReservationSchema.nullable().describe("対応づいた予約。予約なしの来店も 1 件の予約として返る"),
	next_reservation: partnerReservationSummarySchema
		.nullable()
		.describe("この卓の次の予約。「19:00 から予約」の表示に使う"),
});
export type PartnerTicketResult = z.output<typeof partnerTicketResultSchema>;

// ---- 変化の通知（Webhook と GET /events で同じ形） ----

export const PARTNER_EVENT_TYPES = ["reservation.changed", "tables.changed", "connection.changed", "ping"] as const;
export const partnerEventSchema = z.object({
	id: z.string().describe("webhook-id と同じ。同じ ID は 1 回だけ処理する"),
	connection_id: z.string().uuid(),
	type: z.enum(PARTNER_EVENT_TYPES),
	occurred_at: instant(),
	data: z
		.object({
			reservation_id: z.string().uuid().optional(),
			version: z.number().int().optional(),
			status: statusSchema.optional(),
			starts_at: instant().optional(),
			party_size: z.number().int().optional(),
			pos_table_ids: z.array(posIdSchema).optional(),
			pos_ticket_ids: z.array(posIdSchema).optional(),
		})
		.describe("お客様の名前と電話番号は入らない。必要なときは GET で取得する"),
});
export type PartnerEvent = z.output<typeof partnerEventSchema>;
export const partnerEventsQuery = z
	.object({
		after: z.string().max(100).optional().describe("前回の next_cursor。省くと、いまの位置だけを返す"),
		limit: z.coerce.number().int().min(1).max(100).default(50),
	})
	.strict();
export type PartnerEventsQuery = z.output<typeof partnerEventsQuery>;
export const partnerEventListSchema = z.object({
	data: z.array(partnerEventSchema).describe("起きた順。同じ予約が何度も変わっていれば、最後の 1 件だけ"),
	next_cursor: z.string(),
	has_more: z.boolean(),
});
export type PartnerEventList = z.output<typeof partnerEventListSchema>;

// ---- 埋め込み ----

export const EMBED_VIEWS = ["ledger", "reservation_new", "reservation_detail", "guest"] as const;
export type EmbedView = (typeof EMBED_VIEWS)[number];
export const partnerLaunchInput = z.object({
	view: z
		.enum(EMBED_VIEWS)
		.describe("ledger 台帳 / reservation_new 予約の登録 / reservation_detail 予約の詳細 / guest お客様"),
	host: z.enum(["iframe", "webview"]).describe("webview は、アプリの中で直接開くとき"),
	params: z
		.object({
			reservation_id: z.string().uuid().optional(),
			pos_ticket_id: posIdSchema.optional().describe("この伝票に対応づいた予約・お客様を開く"),
			pos_table_id: posIdSchema.optional().describe("予約の登録で、最初に選んでおく卓"),
			party_size: z.number().int().min(1).max(999).optional(),
			phone: z
				.string()
				.regex(/^\+?[0-9-]{4,20}$/)
				.optional()
				.describe("予約の登録で、最初に入れておく電話番号"),
			starts_at: instant().optional(),
		})
		.default({}),
	actor: z
		.object({
			id: z.string().max(100).nullish(),
			name: z.string().trim().max(50).nullish(),
			role: z.string().max(50).nullish().describe("POS の役割名。台帳の権限への読み替えは、店舗の設定で決まる"),
		})
		.default({}),
	device_id: z.string().max(100).nullish(),
	theme: z.enum(["light", "dark"]).optional(),
});
export type PartnerLaunchInput = z.output<typeof partnerLaunchInput>;
export const partnerLaunchSchema = z.object({
	launch_url: z.string().url().describe("60 秒・1 回だけ有効。ログに残さない"),
	expires_at: instant(),
});
export type PartnerLaunch = z.output<typeof partnerLaunchSchema>;

// ---- 失敗の返事（RFC 9457。application/problem+json） ----

/** code → HTTP の番号 */
export const PARTNER_PROBLEM_STATUS = {
	validation_failed: 400,
	invalid_key: 401,
	scope_missing: 403,
	connection_disabled: 403,
	launch_not_allowed: 403,
	not_found: 404,
	sequence_conflict: 409,
	cursor_expired: 410,
	rate_limited: 429,
	internal: 500,
	maintenance: 503,
} as const;
export type PartnerProblemCode = keyof typeof PARTNER_PROBLEM_STATUS;
export const partnerProblemSchema = z.object({
	type: z.string(),
	title: z.string(),
	status: z.number().int(),
	code: z.enum(Object.keys(PARTNER_PROBLEM_STATUS) as [PartnerProblemCode, ...PartnerProblemCode[]]),
	detail: z.string().optional(),
	request_id: z.string().optional().describe("問い合わせのときに伝える番号"),
	errors: z
		.array(z.object({ pointer: z.string(), message: z.string() }))
		.optional()
		.describe("validation_failed のときの、直す項目"),
});
export type PartnerProblem = z.output<typeof partnerProblemSchema>;

// ---- 台帳の画面と、埋め込んだ親の画面とのやり取り（postMessage） ----

/** 台帳 → 親の画面 */
export type EmbedMessageToHost =
	| { source: "reservation-book"; type: "ready"; version: 1 }
	| { source: "reservation-book"; type: "resize"; height: number }
	| { source: "reservation-book"; type: "close" }
	| { source: "reservation-book"; type: "reservation.saved"; reservationId: string }
	/** 接続の有効期限が切れた。新しい launch_url で開き直す */
	| { source: "reservation-book"; type: "auth.required" };
/** 親の画面 → 台帳 */
export const embedMessageFromHost = z.discriminatedUnion("type", [
	z.object({
		source: z.literal("pos"),
		type: z.literal("context"),
		phone: z.string().max(20).optional(),
		partySize: z.number().int().min(1).max(999).optional(),
	}),
	/** 伝票を送った直後など、いますぐ読み直してほしいとき */
	z.object({ source: z.literal("pos"), type: z.literal("refresh") }),
]);
export type EmbedMessageFromHost = z.output<typeof embedMessageFromHost>;
