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

/** 記録がその期間の最初から残っているか。残っていない期間と比べると «増えた» に見える */
export const isRecorded = (span: Span, recordedFrom: string | null): boolean =>
	recordedFrom !== null && recordedFrom <= span.from;

/** 増減の割合（%）。前が 0 なら割合では言えないので null */
export const changePercent = (current: number, previous: number): number | null =>
	previous === 0 ? null : Math.round(((current - previous) / previous) * 100);

export const ratePercent = (part: number, whole: number): number | null =>
	whole === 0 ? null : Math.round((part / whole) * 1000) / 10;

// ---- 次にやるとよいこと ----

export type WeekFacts = {
	/** 店のページと結び付いているか */
	isLinked: boolean;
	/** ネット予約を受けているか。店の設定で止めているときだけ false */
	isWebOpen: boolean;
	/** 満席で断った組と、いちばん多かった曜日と時 */
	declined: { groups: number; peak: { dayOfWeek: number; hour: number } | null };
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
	| { kind: "add_seats"; groups: number; dayOfWeek: number; hour: number }
	| { kind: "reduce_no_show"; groups: number; base: number }
	| { kind: "fill_day"; date: string; people: number; usualPeople: number; hasCoupon: boolean }
	| { kind: "publish_menu" }
	| { kind: "add_photos"; photoCount: number }
	| { kind: "none" };

/** 週に 3 組を断っていれば «たまたま» ではない。空席を増やせば埋まる見込みがある */
const MANY_DECLINED = 3;
/** 2 組以上、かつ 5% 以上で «多い» とみなす。10 組の店の 1 組は偶然なので言わない */
const MANY_NO_SHOW = { groups: 2, percent: 5 };
/** いつもの 7 割に届かない日。ふだん 8 名に満たない日は、数名の差で上下するので言わない */
const WEAK_DAY = { share: 0.7, usualPeople: 8 };
const FEW_PHOTOS = 5;

/**
 * 今週やるとよいことを 1 つだけ選ぶ。3 つ並べると、どれからやるかを店舗の人に考えさせることになる。
 * 順番は «売上を逃している度合い» で決める: 受付が止まっている → 断っている → 来ない → 空いている → 見つけにくい。
 */
export function chooseWeekAction(facts: WeekFacts): WeekAction {
	if (!facts.isWebOpen) return { kind: "reopen_web" };
	const { groups, peak } = facts.declined;
	if (groups >= MANY_DECLINED) {
		if (!facts.isWaitlistOpen) return { kind: "open_waitlist", groups };
		if (peak) return { kind: "add_seats", groups, ...peak };
	}
	const { noShow } = facts;
	const noShowRate = ratePercent(noShow.groups, noShow.base) ?? 0;
	if (noShow.groups >= MANY_NO_SHOW.groups && noShowRate >= MANY_NO_SHOW.percent) {
		return { kind: "reduce_no_show", ...noShow };
	}
	const weakest = facts.upcoming
		.filter((day) => day.usualPeople >= WEAK_DAY.usualPeople && day.people < day.usualPeople * WEAK_DAY.share)
		.sort((a, b) => b.usualPeople - b.people - (a.usualPeople - a.people) || (a.date < b.date ? -1 : 1))[0];
	if (weakest) return { kind: "fill_day", ...weakest, hasCoupon: facts.hasCoupon };
	if (facts.isLinked && !facts.hasMenu) return { kind: "publish_menu" };
	if (facts.isLinked && facts.photoCount < FEW_PHOTOS) return { kind: "add_photos", photoCount: facts.photoCount };
	return { kind: "none" };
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
