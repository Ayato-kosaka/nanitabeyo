/**
 * #2194 分析の API（`/v1/business/stores/:storeId/analytics/...`）と、一般向けのアプリが行動を送る API の入出力。
 *
 * 【設計】
 * - 日付はすべて営業日。期間は両端を含む。
 * - «0» と «まだ記録が無い» を分ける。比べる相手の期間に記録が無ければ `previous` は null。
 * - 客の氏名・連絡先は、どの返事にも入れない。
 */
import { z } from "zod";
import { COMPARES, type Span, type VisitCounts, type VisitFacts, type WeekAction } from "../domain/analytics";
import type { LedgerReasonCode } from "../domain/ledger/reasons";
import { RESERVATION_SOURCES } from "../domain/ledger/types";
import { dateSchema, idSchema } from "./common";

// ---- 一般向け: 店のページで起きたこと ----

export const STORE_ACTIONS = ["page_view", "map_open", "phone_call", "site_open"] as const;
export type StoreAction = (typeof STORE_ACTIONS)[number];
export const STORE_ACTION_PLACES = ["feed", "map", "store_page"] as const;
export type StoreActionPlace = (typeof STORE_ACTION_PLACES)[number];

/**
 * `POST /v1/restaurants/:id/actions` → 204。同じ人の同じ操作は、同じ店で 1 日 1 回だけ数える。
 * 記録に失敗しても、地図や電話を開く動きを止めない（送る側は結果を待たない）。
 */
export const storeActionInput = z.object({
	action: z.enum(STORE_ACTIONS),
	/** どの投稿から来たか */
	dishMediaId: idSchema.nullish(),
	place: z.enum(STORE_ACTION_PLACES),
});
export type StoreActionInput = z.input<typeof storeActionInput>;

// ---- 期間 ----

export const MAX_ANALYTICS_DAYS = 366;
const isSpan = (input: { from: string; to: string }) =>
	input.from <= input.to &&
	(Date.parse(`${input.to}T00:00:00Z`) - Date.parse(`${input.from}T00:00:00Z`)) / 86_400_000 < MAX_ANALYTICS_DAYS;
export const analyticsPeriodInput = z
	.object({ from: dateSchema, to: dateSchema })
	.refine(isSpan, { message: "date_range", path: ["to"] });
export type AnalyticsPeriodInput = z.output<typeof analyticsPeriodInput>;

const compareInput = z.enum(COMPARES).default("previous");
/** 1 週間と 1 日は、必ず同じ曜日と比べる（previous は 7 日前、last_year は 364 日前） */
const weekdayCompareInput = z.enum(["previous", "last_year", "none"]).default("previous");

/** `analytics:read_sales` が無いときに伏せた項目 */
export type AnalyticsHidden = "sales";
export type Groups = { groups: number; people: number };
/** 1 日ぶんの予約。usualPeople は、過去 4 週の同じ時点で入っていた人数の平均。記録が足りなければ null */
export type UpcomingDay = Groups & { date: string; isClosed: boolean; usualPeople: number | null };

/** 1 営業日ぶんの値。指標・グラフ・合計はすべてこの配列から計算する（計算式は domain/analytics の FACT_METRICS） */
export type DayFacts = VisitFacts & {
	date: string;
	/** 営業時間の設定が無く、記録も無い日。«0» と区別する */
	isClosed: boolean;
};
/**
 * 日ごとの値と、比べる期間の値。
 * `compare` は比べる期間。«比較しない» なら null。`previous` は、その期間の記録が始まっていなければ null。
 */
export type FactSeries = {
	days: readonly DayFacts[];
	compare: Span | null;
	previous: readonly DayFacts[] | null;
};
/** 内訳の 1 行。previous は、比べる期間に記録があるときだけ */
export type Breakdown = {
	/** 経路は ReservationSource、曜日は 0〜6、時間帯は営業日の時、人数は 1〜8（8 は 8 名以上）、時期は LeadTime | "unknown"、来店回数は GuestKind */
	key: string;
	current: VisitCounts;
	previous: VisitCounts | null;
};

// ---- 今週のまとめ ----

/** `GET .../analytics/week?to=&compare=`。to を省くと昨日まで */
export const weekReportInput = z.object({ to: dateSchema.optional(), compare: weekdayCompareInput });
export type WeekReportInput = z.output<typeof weekReportInput>;
export type WeekDish = {
	dishMediaId: string;
	dishName: string | null;
	mediaType: "image" | "video";
	thumbnailUrl: string | null;
	/** 見た人が 5 人に満たないときは null */
	impressions: number | null;
	reservations: number;
};
export type WeekReport = FactSeries & {
	from: string;
	to: string;
	/** 店の今日の営業日 */
	today: string;
	/** これより新しい週は、まだ終わっていない */
	isLatest: boolean;
	/** 予約の記録が始まった営業日。1 件も無ければ null */
	recordedFrom: string | null;
	/** 前の 7 日と比べられるようになる営業日。もう比べられるなら null */
	comparableFrom: string | null;
	/** 会計額の通貨 */
	currency: string | null;
	channels: readonly Breakdown[];
	/** 今日からの 7 日に入っている予約 */
	upcoming: readonly UpcomingDay[];
	/** この週に表示の多かった料理。店のページと結び付いていない店舗は null */
	dishes: readonly WeekDish[] | null;
	/** 条件を満たす対応を、優先の高い順に。終わった週を見ているときは空 */
	actions: readonly WeekAction[];
	/** 集計した時刻 */
	generatedMs: number;
	hidden: readonly AnalyticsHidden[];
};

// ---- «なに食べよ» での動き ----

export type DiscoveryCounts = {
	/** 投稿が画面に 1 秒以上出た回数 */
	impressions: number;
	/** 投稿を見た人。同じ日の同じ人は 1 人に数える */
	viewers: number;
	/** 動画を最後まで見た回数 */
	completes: number;
	saves: number;
	/** ここから下は、同じ人の同じ日の操作を 1 回に数える */
	pageViews: number;
	mapOpens: number;
	phoneCalls: number;
	siteOpens: number;
	/** 組。取り消しを除く */
	reservations: number;
	visits: number;
};
export type PostReport = {
	dishMediaId: string;
	dishName: string | null;
	mediaType: "image" | "video";
	thumbnailUrl: string | null;
	postedMs: number;
	/** 見た人が 5 人に満たないときは null */
	counts: Omit<DiscoveryCounts, "reservations" | "visits"> | null;
	/** 予約と来店は店舗の台帳にある数なので、少なくても出す */
	reservations: number;
	visits: number;
};
/** 投稿の並べ替え。予約と来店を除き、見た人が 5 人に満たない投稿は末尾に置く */
export const POST_SORTS = ["impressions", "completes", "saves", "page_views", "reservations", "visits"] as const;
export type PostSort = (typeof POST_SORTS)[number];
export const discoveryReportInput = z
	.object({
		from: dateSchema,
		to: dateSchema,
		compare: compareInput,
		sort: z.enum(POST_SORTS).default("impressions"),
	})
	.refine(isSpan, { message: "date_range", path: ["to"] });
export type DiscoveryReportInput = z.output<typeof discoveryReportInput>;
export type DiscoveryDay = DiscoveryCounts & { date: string };
/** `GET .../analytics/discovery?from=&to=&compare=&sort=` */
export type DiscoveryReport =
	| { state: "not_linked" }
	| {
			state: "ready";
			from: string;
			to: string;
			/** 集計した時刻。まだ 1 日も集計していなければ null */
			updatedMs: number | null;
			/** 指標・グラフ・合計は、この配列から計算する */
			days: readonly DiscoveryDay[];
			compare: Span | null;
			/** 比べる期間の全部の日が集計済みのときだけ */
			previous: readonly DiscoveryDay[] | null;
			/** 0 時台から 23 時台までの表示の数 */
			hours: readonly number[];
			/** 並べ替えの順に 50 件まで */
			posts: readonly PostReport[];
			postCount: number;
	  };

// ---- 予約の分析 ----

export const LEAD_TIMES = ["same_day", "one_to_three", "four_to_seven", "eight_to_thirty", "over_thirty"] as const;
export type LeadTime = (typeof LEAD_TIMES)[number];
export const GUEST_KINDS = ["first", "repeat", "unknown"] as const;
export type GuestKind = (typeof GUEST_KINDS)[number];
/** 内訳の切り口。lead_time の飛び込みは当日、取り込んだ予約は unknown に入れる */
export const BREAKDOWN_KEYS = ["source", "day_of_week", "hour", "party_size", "lead_time", "guest"] as const;
export type BreakdownKey = (typeof BREAKDOWN_KEYS)[number];
export type SlotCount = {
	/** 0 = 日曜 */
	dayOfWeek: number;
	/** 営業日の時（25 = 翌 1 時） */
	hour: number;
	groups: number;
	people: number;
};
export const reservationReportInput = z
	.object({
		from: dateSchema,
		to: dateSchema,
		compare: compareInput,
		source: z.enum(RESERVATION_SOURCES).optional(),
		/** 営業時間帯。応答の periods の id */
		period: idSchema.optional(),
	})
	.refine(isSpan, { message: "date_range", path: ["to"] });
export type ReservationReportInput = z.output<typeof reservationReportInput>;
/** `GET .../analytics/reservations?from=&to=&compare=&source=&period=` */
export type ReservationReport = FactSeries & {
	from: string;
	to: string;
	recordedFrom: string | null;
	currency: string | null;
	breakdowns: Readonly<Record<BreakdownKey, readonly Breakdown[]>>;
	/** 来店した人数。営業日 1 日あたりの平均は openDays で割る */
	slots: readonly SlotCount[];
	/** 期間の中で営業した日の数。0 = 日曜 から */
	openDays: readonly number[];
	/** 期間の中で営業した «時»。0 = 日曜 から。営業時間外と «0 名» を区別する */
	openHours: readonly (readonly number[])[];
	/** 絞り込みに使える営業時間帯。同じ名前の時間帯は 1 つにまとめる */
	periods: readonly { id: string; name: string; startMinute: number; endMinute: number }[];
	stay: { averageMinutes: number; groups: number } | null;
	declined: Groups & {
		/** 別の時間や別の店舗で予約できた組 */
		recovered: number;
		reasons: readonly { reason: LedgerReasonCode; groups: number; previousGroups: number | null }[];
		slots: readonly SlotCount[];
		/** 直前の、同じ日数の期間の組数。記録が無ければ null */
		previousGroups: number | null;
	};
	/**
	 * ほかの予約の席を移して受けた予約（#2303）。取り消し・無断キャンセルも含む。
	 * confirmed は、そのうち配席の確定後に、スタッフが移動を確認して受けた組
	 */
	moved: Groups & { confirmed: number; previousGroups: number | null };
	/** 期間の全部の日の、満席で断った組と、席を移して受けた組 */
	seatingDays: readonly { date: string; declined: number; moved: number }[];
	generatedMs: number;
	hidden: readonly AnalyticsHidden[];
};

// ---- 日報 ----

/** `GET .../analytics/day?date=&compare=`。date を省くと、来店の記録がある直近の営業日。まだ来ていない日は 400 */
export const dayReportInput = z.object({ date: dateSchema.optional(), compare: weekdayCompareInput });
export type DayReportInput = z.output<typeof dayReportInput>;
export type DayReport = {
	date: string;
	today: string;
	/** 営業日が終わっているか。終わる前の数値は途中経過 */
	isOver: boolean;
	facts: DayFacts;
	/** 比べる日（前週または前年の同じ曜日）。«比較しない» なら null */
	compareDate: string | null;
	/** その日の記録が始まっていなければ null */
	previous: DayFacts | null;
	currency: string | null;
	/** 前後の営業日。次の営業日が今日より先なら null */
	previousOpenDate: string;
	nextOpenDate: string | null;
	hours: readonly Breakdown[];
	channels: readonly Breakdown[];
	guests: readonly Breakdown[];
	stay: ReservationReport["stay"];
	/** 来店した組が利用したコース */
	courses: readonly { name: string; quantity: number; groups: number }[];
	/** 満席によるお断り。others は、営業時間外など «満席» に数えない理由で断った組（#2303） */
	declined: Groups & { recovered: number; others: number };
	/** 席を移して受けた予約（#2303） */
	moved: Groups & { confirmed: number };
	/** 来店と無断キャンセルのどちらの記録も無い予約。残っている間は、この日の数値が確定しない */
	unsettled: Groups;
	/** 翌営業日（休業日を飛ばした、次に営業する日）の予約 */
	next: Groups & {
		date: string;
		/** 5 名以上の予約 */
		largeGroups: number;
		/** これまでに来店の無い顧客の予約 */
		newGuestGroups: number;
		/** 最初の来店の予定。営業日の 0 時からの分 */
		firstMinute: number | null;
		hours: readonly (Groups & { hour: number })[];
	};
	/** この日の申し送り */
	notes: readonly { id: string; body: string; authorName: string | null; createdMs: number }[];
	generatedMs: number;
	hidden: readonly AnalyticsHidden[];
};
