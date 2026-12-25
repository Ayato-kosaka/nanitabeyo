/**
 * #2197 投稿の募集の状態と、受け付ける条件（正本）。API と画面の両方がここを読む。
 *
 * 【設計】
 * - 店舗が購入するのは «投稿の募集» であって、表示の順位ではない。おすすめと検索はこの機能の表を読まない。
 * - 審査を通ってから支払う。先に支払うと、差し戻しのたびに返金が起きる。
 * - 金額と率は `ads.rule_versions` の行だけに置く。このファイルには書かない。
 */
import { addDays } from "../serviceDate";

export const CAMPAIGN_STATUSES = [
	"draft",
	"in_review",
	"rejected",
	"awaiting_payment",
	"scheduled",
	"active",
	"paused",
	"ended",
	"settling",
	"settled",
	"canceled",
] as const;
export type CampaignStatus = (typeof CAMPAIGN_STATUSES)[number];

export type CampaignAction = "edit" | "submit" | "withdraw" | "discard" | "pay" | "cancel" | "pause" | "resume";
const ALLOWED: Readonly<Record<CampaignStatus, readonly CampaignAction[]>> = {
	draft: ["edit", "submit", "discard"],
	in_review: ["withdraw", "discard"],
	rejected: ["edit", "submit", "discard"],
	awaiting_payment: ["pay", "discard"],
	scheduled: ["cancel"],
	active: ["pause", "cancel"],
	paused: ["resume", "cancel"],
	ended: [],
	settling: [],
	settled: [],
	canceled: [],
};
/** いま行える操作。画面はこれだけを出し、API も同じ表で断る */
export const campaignActions = (status: CampaignStatus) => ALLOWED[status];
/** 支払いより後。取りやめると返金や精算が起きる */
export const isPaidStatus = (status: CampaignStatus) =>
	["scheduled", "active", "paused", "ended", "settling", "settled"].includes(status);

export const MIN_CAMPAIGN_DAYS = 7;
export const MAX_CAMPAIGN_DAYS = 60;
/** 開始日は、この日数より先まで選べない */
export const MAX_LEAD_DAYS = 90;
/** 最低予算の何倍まで受け付けるか。桁の入力間違いを止める */
export const MAX_BUDGET_RATIO = 100;
/** 作成の画面に表示する広告原資の選択肢（最低額の倍数） */
export const BUDGET_STEPS = [1, 3, 5, 10] as const;
export const MAX_FOCUS_ITEMS = 5;

export type PeriodProblem = "too_early" | "too_far" | "too_short" | "too_long";
/** 両端の日を含む期間。審査があるので、開始は明日から */
export function periodProblem(period: { startsOn: string; endsOn: string }, today: string): PeriodProblem | null {
	const { startsOn, endsOn } = period;
	if (startsOn <= today) return "too_early";
	if (startsOn > addDays(today, MAX_LEAD_DAYS)) return "too_far";
	if (endsOn < addDays(startsOn, MIN_CAMPAIGN_DAYS - 1)) return "too_short";
	if (endsOn > addDays(startsOn, MAX_CAMPAIGN_DAYS - 1)) return "too_long";
	return null;
}

export type CampaignDemand = "rating" | "hashtag" | "praise" | "edit";
const DEMANDS: readonly (readonly [CampaignDemand, RegExp])[] = [
	["rating", /[★☆⭐]|星\s*[0-9０-９一二三四五]|(?:満点|高評価|高い評価|[45４５]\s*点以上)/],
	["hashtag", /[#＃]|ハッシュタグ|タグ付け/],
	[
		"praise",
		/(?:おいし|美味し|良)(?:い|かった)(?:と|って)|褒め|ほめて|良い(?:感想|口コミ|レビュー)|悪い(?:感想|口コミ|レビュー|こと)/,
	],
	["edit", /(?:修正|削除|書き直)(?:して|を|し)|事前に?(?:確認|チェック)|投稿前に/],
];
/**
 * 案内文に、投稿の中身への注文が入っていないか。
 * 評価や文言を条件にした投稿は «投稿者の感想» ではなくなり、広告の表示のきまりにも、閲覧する人の信頼にも反する。
 */
export const demandsIn = (text: string | null): CampaignDemand[] =>
	text === null ? [] : DEMANDS.filter(([, pattern]) => pattern.test(text)).map(([demand]) => demand);
