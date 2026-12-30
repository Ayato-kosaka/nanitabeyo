/**
 * #2194 サイトコントローラー（グルメサイトの予約をまとめて送ってくる相手）との連携の API
 * （`/v1/business/stores/:storeId/channels`）と、届いた予約の «共通の形»。
 *
 * 【設計】相手ごとの電文は adapter が共通の形に直す。ここから先（重複・順番・台帳への書き込み・在庫）は
 * 相手が変わっても同じコードを通る。相手の仕様が決まったら、足すのは adapter 1 ファイル。
 */
import { z } from "zod";
import {
	guestEmailSchema,
	idSchema,
	instantMsSchema,
	optionalTextSchema,
	pageInput,
	textSchema,
	type Page,
} from "./common";

/** 相手が送ってきた予約 1 件の «その時点の姿»。差分ではなく全部が入る */
export const channelBookingSchema = z.object({
	/** 相手の予約番号。相手の中で変わらない */
	externalId: textSchema(200),
	/** 相手の中で何番目の姿か。大きいほど新しい。順番が入れ替わって届いた古い姿を捨てる */
	revision: z.number().int().min(0),
	status: z.enum(["booked", "cancelled"]),
	/** 予約が入ったサイトの名前（«グルメサイト A»） */
	media: optionalTextSchema(100),
	startMs: instantMsSchema,
	partySize: z.number().int().min(1).max(1000),
	childCount: z.number().int().min(0).max(1000).default(0),
	durationMinutes: z.number().int().min(5).max(1440).nullable().default(null),
	/** 相手の席の種類・コースの番号。対応表（channel_mappings）で台帳の ID に直す */
	seatTypeCode: optionalTextSchema(100),
	courses: z
		.array(
			z.object({ code: textSchema(100), name: optionalTextSchema(200), quantity: z.number().int().min(1).max(1000) }),
		)
		.max(20)
		.default([]),
	guest: z.object({
		name: optionalTextSchema(100),
		phoneE164: z
			.string()
			.regex(/^\+[1-9]\d{6,14}$/)
			.nullable()
			.default(null),
		email: guestEmailSchema.nullable().default(null),
		language: z.string().max(20).default("ja"),
	}),
	request: optionalTextSchema(2000),
});
export type ChannelBooking = z.output<typeof channelBookingSchema>;

/** 相手から届いた 1 通。id が同じものは 2 度目を捨てる */
export type ChannelEvent = { id: string; booking: ChannelBooking };

export const CHANNEL_EVENT_RESULTS = ["received", "processed", "ignored", "failed"] as const;
export type ChannelEventResult = (typeof CHANNEL_EVENT_RESULTS)[number];
/** 届いたのに台帳へ入れなかった理由 */
export const CHANNEL_EVENT_REASONS = [
	"duplicate",
	"older_revision",
	"already_cancelled",
	"unknown_booking",
	"rejected_by_ledger",
] as const;
export type ChannelEventReason = (typeof CHANNEL_EVENT_REASONS)[number];

export const MAPPING_KINDS = ["seat_type", "course"] as const;
export type MappingKind = (typeof MAPPING_KINDS)[number];

export type ChannelConnection = {
	id: string;
	adapter: string;
	adapterName: string;
	/** mock は «お試し»。本物のサイトには何も送っていない */
	mode: "mock" | "live";
	/** paused: サイトでは満席に見せている。それでも届いた予約は台帳に入れる（断ると、客は店に来てしまう） */
	status: "active" | "paused" | "error";
	createdMs: number;
	/** 最後に予約の通知を受信した時刻 */
	lastReceivedMs: number | null;
	/** 最後に空席・取消を送信できた時刻 */
	lastSentMs: number | null;
	/** 最後に通信できた時刻（受信・送信・照合のどれか） */
	lastSuccessMs: number | null;
	lastErrorMs: number | null;
	lastError: string | null;
	/** 通信できない状態が始まった時刻。通信できているときは null */
	downSinceMs: number | null;
	/** 直近の照合。まだ行っていなければ null */
	lastCheck: ChannelCheck | null;
	/** 届いたが、まだ台帳に入れていない件数 */
	waitingInbound: number;
	/** 送れていない在庫・取消の件数 */
	waitingOutbound: number;
	/** 台帳と結び付いていない席の種類・コースの数 */
	unmapped: number;
};
/**
 * サイトの予約と台帳の予約の照合（毎時）。
 * 届いていなかった通知の取り込みと、店舗の変更の再送は自動で行い、残った不一致だけを人に見せる
 */
export type ChannelCheck = {
	checkedMs: number;
	/** これからの予約の件数 */
	siteCount: number;
	ledgerCount: number;
	/** 届いていなかった予約・変更・取消のうち、照合で取り込んだ件数 */
	recovered: number;
	/** 店舗の変更をサイトへ再送した件数 */
	resent: number;
	mismatchCount: number;
	/** 先頭の 20 件 */
	mismatches: readonly ChannelMismatch[];
};
export type ChannelMismatch = {
	/** missing: 台帳に無い / extra: サイトに無い / different: 内容が違う */
	kind: "missing" | "extra" | "different";
	externalId: string;
	reservationId: string | null;
	startMs: number;
	partySize: number;
};
/** `GET .../channels` */
export type ChannelOverview = {
	siteController: ChannelConnection | null;
	/** つなげる相手 */
	adapters: readonly { code: string; name: string; mode: "mock" | "live" }[];
};
/** `POST .../channels/site-controller` */
export const connectChannelInput = z.object({ adapter: textSchema(40) });
/** `POST .../channels/site-controller/check`: いますぐ照合する。返り値は ChannelOverview */
/** `PUT .../channels/site-controller/status` */
export const channelStatusInput = z.object({ status: z.enum(["active", "paused", "disconnected"]) });

export type ChannelMapping = {
	id: string;
	kind: MappingKind;
	externalId: string;
	externalName: string | null;
	internalId: string | null;
	mappedBy: "auto" | "manual";
};
export type ChannelMappings = {
	items: readonly ChannelMapping[];
	options: Readonly<Record<MappingKind, readonly { id: string; name: string }[]>>;
};
/** `PUT .../channels/site-controller/mappings/:id` */
export const mapChannelInput = z.object({ internalId: idSchema.nullable() });

/** `GET .../channels/site-controller/events`。新しい順 */
export const channelEventsInput = pageInput;
export type ChannelEventRecord = {
	id: string;
	eventId: string;
	receivedMs: number;
	result: ChannelEventResult;
	reason: ChannelEventReason | null;
	externalId: string;
	revision: number;
	status: ChannelBooking["status"];
	/** 同じ予約の、それより前の内容が届いている */
	isChange: boolean;
	media: string | null;
	startMs: number;
	partySize: number;
	reservationId: string | null;
};
export type ChannelEvents = Page<ChannelEventRecord>;

/** 送る在庫。席の種類 × 時刻ごとの «あと何組受けられるか»。受けられない時刻は 0 */
export type ChannelInventory = {
	serviceDate: string;
	/** この在庫を数えたときの台帳の番号。相手は古い番号のものを捨てる */
	seq: number;
	isClosed: boolean;
	seatTypes: readonly {
		seatTypeId: string;
		externalId: string | null;
		slots: readonly { startMs: number; remaining: number; minParty: number; maxParty: number }[];
	}[];
};

// ---- お試しの相手（`.../channels/practice-site`） ----

/** 通知が途中で失われた（サイトの中では成立している）。照合で見つかる */
const isLost = z.boolean().default(false);
/** 画面から «サイトから予約が来た» を起こす */
export const practiceSiteInput = z.discriminatedUnion("type", [
	z.object({
		type: z.literal("book"),
		startMs: instantMsSchema,
		partySize: z.number().int().min(1).max(100),
		guestName: textSchema(100),
		phoneE164: channelBookingSchema.shape.guest.shape.phoneE164,
		media: optionalTextSchema(100),
		seatTypeCode: optionalTextSchema(100),
		courseCode: optionalTextSchema(100),
		request: optionalTextSchema(500),
		/** 同じ通知が 2 回届く */
		isSentTwice: z.boolean().default(false),
		isLost,
	}),
	z.object({
		type: z.literal("change"),
		externalId: textSchema(200),
		startMs: instantMsSchema.optional(),
		partySize: z.number().int().min(1).max(100).optional(),
		/** 変更の前の姿が、変更の後から届く */
		isOutOfOrder: z.boolean().default(false),
		isLost,
	}),
	z.object({ type: z.literal("cancel"), externalId: textSchema(200), isLost }),
	/** 相手の側が落ちたことにする。在庫と取消が送れなくなる */
	z.object({ type: z.literal("outage"), isDown: z.boolean() }),
]);
export type PracticeSiteInput = z.output<typeof practiceSiteInput>;
export type PracticeSiteBooking = ChannelBooking & { reservationId: string | null; storeStatus: string | null };
/** `GET .../channels/practice-site` */
export type PracticeSite = {
	isDown: boolean;
	bookings: readonly PracticeSiteBooking[];
	/** 相手に届いている、日ごとの最新の在庫 */
	inventory: readonly (ChannelInventory & { receivedMs: number })[];
	/** 相手が持っている席の種類とコースの番号 */
	seatTypes: readonly { code: string; name: string }[];
	courses: readonly { code: string; name: string }[];
};
