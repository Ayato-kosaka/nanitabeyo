/**
 * #2194 分析の API（`/v1/business/stores/:storeId/analytics/...`）と、一般向けのアプリが行動を送る API の入出力。
 *
 * 【設計】
 * - 日付はすべて営業日。期間は両端を含む。
 * - «0» と «まだ記録が無い» を分ける。比べる相手の期間に記録が無ければ `previous` は null。
 * - 客の氏名・連絡先は、どの返事にも入れない。
 */
import { z } from "zod";
import type { WeekAction } from "../domain/analytics";
import type { LedgerReasonCode } from "../domain/ledger/reasons";
import type { ReservationSource } from "../domain/ledger/types";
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

/** `analytics:read_sales` が無いときに伏せた項目 */
export type AnalyticsHidden = "sales";
export type Groups = { groups: number; people: number };
export type Sales = {
	/** 会計額の入った来店の合計（通貨の最小単位） */
	amount: number;
	currency: string;
	/** 会計額の入った来店の組と人数。全部の来店とは限らない */
	groups: number;
	people: number;
};

// ---- 今週のまとめ ----

/** `GET .../analytics/week?to=`。to を省くと昨日まで */
export const weekReportInput = z.object({ to: dateSchema.optional() });
export type WeekReport = {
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
	days: readonly { date: string; people: number; groups: number; previousPeople: number | null }[];
	visits: { current: Groups; previous: Groups | null; lastYear: Groups | null };
	/** 今日からの 7 日に入っている予約。usual は、これまで同じ時点で入っていた数の平均（過去 4 週） */
	upcoming: Groups & { from: string; to: string; usualPeople: number | null };
	/** 満席で断った組。recovered は、別の時間や別の店舗で予約できた組 */
	declined: { groups: number; recovered: number; previousGroups: number | null };
	/** base は、来店か無断キャンセルのどちらかになった予約（飛び込みを除く） */
	noShow: { groups: number; base: number; previous: { groups: number; base: number } | null };
	/** «なに食べよ» での表示。店のページと結び付いていない店舗は null */
	discovery: { impressions: number; pageViews: number; previousImpressions: number | null } | null;
	/** 会計額の入った来店が無ければ null。伏せたときは hidden に sales が入る */
	sales: { current: Sales; previous: Sales | null } | null;
	/** 終わった週を見ているときは null */
	action: WeekAction | null;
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
/** `GET .../analytics/discovery?from=&to=` */
export type DiscoveryReport =
	| { state: "not_linked" }
	| {
			state: "ready";
			from: string;
			to: string;
			/** 集計した時刻。まだ 1 日も集計していなければ null */
			updatedMs: number | null;
			totals: DiscoveryCounts;
			/** 比べる期間の全部の日が集計済みのときだけ */
			previous: DiscoveryCounts | null;
			days: readonly { date: string; impressions: number; pageViews: number }[];
			/** 0 時台から 23 時台までの表示の数 */
			hours: readonly number[];
			/** 来店・予約・表示の多い順に 50 件まで */
			posts: readonly PostReport[];
			postCount: number;
	  };

// ---- 予約の分析 ----

export const LEAD_TIMES = ["same_day", "one_to_three", "four_to_seven", "eight_to_thirty", "over_thirty"] as const;
export type LeadTime = (typeof LEAD_TIMES)[number];
export type SlotCount = {
	/** 0 = 日曜 */
	dayOfWeek: number;
	/** 営業日の時（25 = 翌 1 時） */
	hour: number;
	groups: number;
	people: number;
};
export type ReservationTotals = {
	/** 店舗が受けた予約と飛び込み。取り消し・無断キャンセルも含む */
	booked: Groups;
	visited: Groups;
	/** 受けたあとに取り消されたもの */
	cancelled: number;
	noShow: number;
	/** 来店か無断キャンセルのどちらかになった予約（飛び込みを除く） */
	noShowBase: number;
};
/** `GET .../analytics/reservations?from=&to=` */
export type ReservationReport = {
	from: string;
	to: string;
	recordedFrom: string | null;
	totals: ReservationTotals;
	previous: ReservationTotals | null;
	channels: readonly (Groups & { source: ReservationSource; cancelled: number; noShow: number })[];
	/** 取り消しと無断キャンセルを除いた予約と飛び込み */
	slots: readonly SlotCount[];
	/** 期間の中で営業した日の数。0 = 日曜 から */
	openDays: readonly number[];
	/** 8 は 8 名以上 */
	partySizes: readonly { size: number; groups: number }[];
	leadTimes: readonly { lead: LeadTime; groups: number }[];
	/** 来店した組。unknown は、だれの予約か分からないもの（名前や電話の無い飛び込みなど） */
	guests: { first: number; repeat: number; unknown: number };
	stay: { averageMinutes: number; groups: number } | null;
	/** 席の埋まり。座席の数 × 営業時間のうち、客が使った割合を出す材料（座席 × 分） */
	occupancy: readonly { dayOfWeek: number; usedSeatMinutes: number; openSeatMinutes: number }[];
	declined: Groups & {
		recovered: number;
		reasons: readonly { reason: LedgerReasonCode; groups: number }[];
		slots: readonly SlotCount[];
		/** 直前の、同じ日数の期間の組数。記録が無ければ null */
		previousGroups: number | null;
	};
	/**
	 * ほかの予約の席を移して受けた予約（#2303）。取り消し・無断キャンセルも含む。
	 * confirmed は、そのうち席割りの確定後に、スタッフが移動を確認して受けた組
	 */
	moved: Groups & { confirmed: number; previousGroups: number | null };
	/** 期間の全部の日の、満席で断った組と、席を移して受けた組 */
	seatingDays: readonly { date: string; declined: number; moved: number }[];
	sales: Sales | null;
	hidden: readonly AnalyticsHidden[];
};

// ---- 日報 ----

/** `GET .../analytics/day?date=`。date を省くと、いまの営業日。まだ来ていない日は 400 */
export const dayReportInput = z.object({ date: dateSchema.optional() });
export type DayReport = {
	date: string;
	today: string;
	/** 営業日が終わっているか。終わる前の数値は途中経過 */
	isOver: boolean;
	totals: ReservationTotals;
	/** 1 週間前の同じ曜日。記録が無ければ null */
	lastWeek: { date: string; visited: Groups; sales: Sales | null } | null;
	/** 来店した組の、来店の時（営業日の時。25 = 翌 1 時） */
	hours: readonly (Groups & { hour: number })[];
	channels: ReservationReport["channels"];
	guests: ReservationReport["guests"];
	stay: ReservationReport["stay"];
	/** 来店した組が利用したコース */
	courses: readonly { name: string; quantity: number; groups: number }[];
	/** 満席によるお断り。others は、営業時間外など «満席» に数えない理由で断った組（#2303） */
	declined: Groups & { recovered: number; others: number };
	/** 席を移して受けた予約（#2303） */
	moved: Groups & { confirmed: number };
	/** 来店と無断キャンセルのどちらの記録も無い予約。残っている間は、この日の数値が確定しない */
	unsettled: Groups;
	/** 翌日の予約 */
	next: Groups & { date: string };
	/** この日の申し送り */
	notes: readonly { id: string; body: string; authorName: string | null }[];
	sales: Sales | null;
	hidden: readonly AnalyticsHidden[];
};
