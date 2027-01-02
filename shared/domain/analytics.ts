/**
 * #2194 分析の数え方（正本）。API と画面の両方がここを読む。
 *
 * 【設計】
 * - «直近 7 日» は昨日までの 7 日。今日を入れると、開店前に見た店ではいつも «先週より少ない» と出る。
 *   どの 7 日にも同じ曜日が 1 日ずつ入るので、そのまま比べられる。
 * - 見た人が 5 人に満たない投稿は、数を出さない。常連だけが見る店では、少ない数から «だれが見たか» が分かる。
 */
import type { RejectReason } from "./availability";
import { addDays } from "./serviceDate";

export const WEEK_DAYS = 7;
/** これより少ない人数は伏せる */
export const MIN_VIEWERS = 5;

export type Span = { from: string; to: string };
/** `to` までの 7 日 */
export const weekEnding = (to: string): Span => ({ from: addDays(to, 1 - WEEK_DAYS), to });

export const daysIn = ({ from, to }: Span): number =>
	Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1;

/** すぐ前の、同じ長さの期間。7 日の倍数なら曜日もそろう */
export const spanBefore = (span: Span): Span => ({
	from: addDays(span.from, -daysIn(span)),
	to: addDays(span.from, -1),
});
/** 去年の同じ曜日の並び（52 週前） */
export const spanLastYear = ({ from, to }: Span): Span => ({ from: addDays(from, -364), to: addDays(to, -364) });

/** 比べる相手。previous_month は «先月» «今月» を選んだとき（日数の違う前の月と、日付の並びでそろえる） */
export const COMPARES = ["previous", "previous_month", "last_year", "none"] as const;
export type Compare = (typeof COMPARES)[number];

/** 1 か月前の同じ日付。前の月に無い日（31 日など）は月末にする */
function monthBefore(date: string): string {
	const lastDay = addDays(`${date.slice(0, 7)}-01`, -1);
	const day = `${lastDay.slice(0, 7)}-${date.slice(8)}`;
	return day < lastDay ? day : lastDay;
}
const isMonthEnd = (date: string) => addDays(date, 1).slice(0, 7) !== date.slice(0, 7);

export function compareSpan(span: Span, compare: Compare): Span | null {
	if (compare === "none") return null;
	if (compare === "last_year") return spanLastYear(span);
	if (compare === "previous") return spanBefore(span);
	// 月末までの期間は、前の月も月末まで取る（11 月 30 日 → 10 月 31 日）
	const to = isMonthEnd(span.to) ? addDays(`${span.to.slice(0, 7)}-01`, -1) : monthBefore(span.to);
	return { from: monthBefore(span.from), to };
}

/** 記録がその期間の最初から残っているか。残っていない期間と比べると «増えた» に見える */
export const isRecorded = (span: Span, recordedFrom: string | null): boolean =>
	recordedFrom !== null && recordedFrom <= span.from;

/** 増減の割合（%）。前が 0 なら割合では言えないので null */
export const changePercent = (current: number, previous: number): number | null =>
	previous === 0 ? null : Math.round(((current - previous) / previous) * 100);

export const ratePercent = (part: number, whole: number): number | null =>
	whole === 0 ? null : Math.round((part / whole) * 1000) / 10;

// ---- 指標 ----

/** 足し算できる値だけを持つ。率は、足した後の値から計算する（率どうしを平均すると、合計と合わなくなる） */
export type VisitCounts = {
	/** 来店として記録した予約と飛び込み */
	people: number;
	groups: number;
	/** 店舗が受けた予約。取り消しと無断キャンセルを含み、飛び込みを除く */
	requested: number;
	cancelled: number;
	noShow: number;
	/** 来店日を迎えた予約（来店か無断キャンセルのどちらかになったもの。飛び込みを除く） */
	noShowBase: number;
	/** 会計額の合計（通貨の最小単位）と、会計額を登録した来店の人数。見る権限が無ければ null */
	sales: number | null;
	billedPeople: number | null;
};
export type VisitFacts = VisitCounts & {
	/** 席の不足で受けられなかった予約の組数 */
	declined: number;
	/** 客席の稼働（座席 × 分） */
	usedSeatMinutes: number;
	openSeatMinutes: number;
};

const addNullable = (a: number | null, b: number | null) => (a === null || b === null ? null : a + b);
/** 日別の値から期間の合計を出す。指標・グラフ・内訳の合計が必ず一致するよう、合計はここでだけ作る */
export const totalFacts = (rows: readonly VisitFacts[]): VisitFacts =>
	rows.reduce<VisitFacts>(
		(total, row) => ({
			people: total.people + row.people,
			groups: total.groups + row.groups,
			requested: total.requested + row.requested,
			cancelled: total.cancelled + row.cancelled,
			noShow: total.noShow + row.noShow,
			noShowBase: total.noShowBase + row.noShowBase,
			sales: addNullable(total.sales, row.sales),
			billedPeople: addNullable(total.billedPeople, row.billedPeople),
			declined: total.declined + row.declined,
			usedSeatMinutes: total.usedSeatMinutes + row.usedSeatMinutes,
			openSeatMinutes: total.openSeatMinutes + row.openSeatMinutes,
		}),
		{
			people: 0,
			groups: 0,
			requested: 0,
			cancelled: 0,
			noShow: 0,
			noShowBase: 0,
			sales: 0,
			billedPeople: 0,
			declined: 0,
			usedSeatMinutes: 0,
			openSeatMinutes: 0,
		},
	);

const share = (part: number, whole: number) => (whole === 0 ? null : (part / whole) * 100);
/** 画面に出す指標の計算式。値が無い（分母が 0・会計額が 1 件も無い）ときは null */
export const VISIT_METRICS = {
	people: (row: VisitCounts) => row.people,
	groups: (row: VisitCounts) => row.groups,
	/** 来店があるのに会計額が 1 件も無い期間を «0 円» と書かない */
	sales: (row: VisitCounts) => (row.billedPeople === 0 && row.people > 0 ? null : row.sales),
	spend: (row: VisitCounts) => (row.sales !== null && row.billedPeople ? row.sales / row.billedPeople : null),
	booked: (row: VisitCounts) => row.requested - row.cancelled,
	cancelRate: (row: VisitCounts) => share(row.cancelled, row.requested),
	noShowRate: (row: VisitCounts) => share(row.noShow, row.noShowBase),
} as const;
export const FACT_METRICS = {
	...VISIT_METRICS,
	declined: (row: VisitFacts) => row.declined,
	occupancy: (row: VisitFacts) => share(row.usedSeatMinutes, row.openSeatMinutes),
} as const;
export type FactMetric = keyof typeof FACT_METRICS;

// ---- 次にやるとよいこと ----

export type WeekFacts = {
	/** 店のページと結び付いているか */
	isLinked: boolean;
	/** ネット予約を受けているか。店の設定で止めているときだけ false */
	isWebOpen: boolean;
	/** 満席で断った組と、いちばん多かった曜日と時 */
	declined: { groups: number; peak: { dayOfWeek: number; hour: number; groups: number } | null };
	isWaitlistOpen: boolean;
	noShow: { groups: number; base: number };
	/** これからの 7 日で、いつもより予約の少ない日 */
	upcoming: readonly { date: string; people: number; usualPeople: number }[];
	hasCoupon: boolean;
	hasMenu: boolean;
	/** 公開中のメニューの料理の写真 */
	photoCount: number;
};

export type WeekAction =
	| { kind: "reopen_web" }
	| { kind: "open_waitlist"; groups: number }
	| { kind: "add_seats"; groups: number; dayOfWeek: number; hour: number; peakGroups: number }
	| { kind: "reduce_no_show"; groups: number; base: number }
	| { kind: "fill_day"; date: string; people: number; usualPeople: number; hasCoupon: boolean }
	| { kind: "publish_menu" }
	| { kind: "add_photos"; photoCount: number };

/** 週に 3 組を断っていれば «たまたま» ではない。空席を増やせば埋まる見込みがある */
const MANY_DECLINED = 3;
/** 2 組以上、かつ 5% 以上で «多い» とみなす。10 組の店の 1 組は偶然なので言わない */
const MANY_NO_SHOW = { groups: 2, percent: 5 };
/** いつもの 7 割に届かない日。ふだん 8 名に満たない日は、数名の差で上下するので言わない */
const WEAK_DAY = { share: 0.7, usualPeople: 8 };
const FEW_PHOTOS = 5;

/** 予約がいつもより少ない日。差の大きい順。週間レポートとホームが同じ基準で示す */
export const weakDays = <Day extends { date: string; people: number; usualPeople: number }>(
	days: readonly Day[],
): Day[] =>
	days
		.filter((day) => day.usualPeople >= WEAK_DAY.usualPeople && day.people < day.usualPeople * WEAK_DAY.share)
		.sort((a, b) => b.usualPeople - b.people - (a.usualPeople - a.people) || (a.date < b.date ? -1 : 1));

/**
 * 条件を満たす対応を、優先の高い順にすべて返す。画面は根拠の数値の下に、1 つの面につき 1 件だけを出す。
 * 順番は «売上を逃している度合い» で決める: 受付が止まっている → 断っている → 来ない → 空いている → 見つけにくい。
 */
export function weekActions(facts: WeekFacts): WeekAction[] {
	const actions: WeekAction[] = [];
	if (!facts.isWebOpen) actions.push({ kind: "reopen_web" });
	const { groups, peak } = facts.declined;
	if (groups >= MANY_DECLINED) {
		if (!facts.isWaitlistOpen) actions.push({ kind: "open_waitlist", groups });
		if (peak) {
			actions.push({
				kind: "add_seats",
				groups,
				dayOfWeek: peak.dayOfWeek,
				hour: peak.hour,
				peakGroups: peak.groups,
			});
		}
	}
	const { noShow } = facts;
	const noShowRate = ratePercent(noShow.groups, noShow.base) ?? 0;
	if (noShow.groups >= MANY_NO_SHOW.groups && noShowRate >= MANY_NO_SHOW.percent) {
		actions.push({ kind: "reduce_no_show", ...noShow });
	}
	const [weakest] = weakDays(facts.upcoming);
	if (weakest) actions.push({ kind: "fill_day", ...weakest, hasCoupon: facts.hasCoupon });
	if (facts.isLinked && !facts.hasMenu) actions.push({ kind: "publish_menu" });
	if (facts.isLinked && facts.photoCount < FEW_PHOTOS) {
		actions.push({ kind: "add_photos", photoCount: facts.photoCount });
	}
	return actions;
}

/** 席があれば受けられた予約を断った理由。営業時間の外や、人数の設定の外で断ったものは入れない */
export const FULL_REASONS = [
	"full",
	"no_table_for_party",
	"arrival_limit",
	"concurrent_limit",
	"early_min_party",
	"kept_for_store",
	"private_hire",
	"private_hire_conflict",
] as const satisfies readonly RejectReason[];
