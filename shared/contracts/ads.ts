/**
 * #2197 投稿の募集と報酬の API の型。
 *
 * - 店舗: `/v1/business/stores/:storeId/ads`（`ads:write`。支払いと、支払った後の取りやめは `ads:pay`）
 * - 運営: `/v1/admin/ads`
 * - 投稿者: `/v1/post-campaigns`・`/v1/users/me/rewards`
 *
 * 【設計】
 * - 率と金額は規則の版（ads.rule_versions）から送る。画面は計算の式だけを共有し、値を持たない。
 * - 投稿者の氏名と利用者 ID は店舗へ送らない。店舗が投稿者を指名・選別できないようにする。
 */
import { z } from "zod";
import { CAMPAIGN_STATUSES, MAX_FOCUS_ITEMS, type CampaignDemand, type CampaignStatus } from "../domain/ads/campaign";
import type { PayoutRule, PayoutSplit } from "../domain/ads/payout";
import type { InvalidReason, RewardKind, RewardWeights, Settlement } from "../domain/ads/rewards";
import { dateSchema, idSchema, optionalTextSchema, pageInput, queryList, textSchema } from "./common";

const lockNo = z.number().int().min(0);
const amountMinor = z.number().int().min(1).max(1_000_000_000);

// ---- 店舗 ----

export const campaignInput = z
	.object({
		title: textSchema(60),
		/** 投稿者への案内文。評価・文言・ハッシュタグ・修正を条件にすると、審査へ出せない */
		message: optionalTextSchema(500),
		focusMenuItemIds: z
			.array(idSchema)
			.max(MAX_FOCUS_ITEMS)
			.transform((ids) => [...new Set(ids)]),
		/** 店舗の時刻の日付。両端の日を含む */
		startsOn: dateSchema,
		endsOn: dateSchema,
		budgetMinor: amountMinor,
	})
	.refine(({ startsOn, endsOn }) => startsOn <= endsOn, { path: ["endsOn"], message: "before_start" });
export const createCampaignInput = z.intersection(campaignInput, z.object({ id: idSchema }));
export const updateCampaignInput = z.intersection(campaignInput, z.object({ lockNo }));
/** 状態だけを変える操作（審査へ出す・取り下げる・支払う・止める・再開する） */
export const campaignStepInput = z.object({ lockNo });
/**
 * 店舗が審査への提出のときに同意する、広告の表示と依頼の条件の版。
 * 内容（店舗向けの画面の `agree*` の文言）を変えたら上げる。古い画面からの提出は断り、同意を取り直す。
 */
export const CAMPAIGN_TERMS_VERSION = "2026-12-25";
export const campaignSubmitInput = z.object({ lockNo, termsVersion: z.literal(CAMPAIGN_TERMS_VERSION) });
export type CampaignInput = z.output<typeof campaignInput>;

/** いまの規則。画面で、支払う額と報酬の上限を計算するために使う */
export type CampaignRule = {
	version: number;
	creatorRateBp: number;
	surchargeBp: number;
	/** 投稿者 1 名が受け取れる割合の上限（分配の総額に対する割合）。超えた分は、ほかの投稿者へ配分し直す */
	capPerCreatorBp: number | null;
	minBudgetMinor: number;
	attributionDays: number;
	/** 成果として数える種類（点が 0 でないもの） */
	kinds: RewardKind[];
};
/** `off` は受け付けていない、`fake` はお試し（実際の支払いは起きない） */
export type AdsMoneyMode = "off" | "fake";

export type CampaignSummary = {
	id: string;
	title: string;
	status: CampaignStatus;
	startsOn: string;
	endsOn: string;
	budgetMinor: number;
	chargeMinor: number;
	currency: string;
	/** 対象になった投稿の数 */
	posts: number;
	lockNo: number;
};
export type CampaignList = {
	items: CampaignSummary[];
	/** null なら、規則が登録されていないので作成できない */
	rule: CampaignRule | null;
	money: AdsMoneyMode;
	/** 店舗の確認が済んでいないと、審査へ出せない */
	isVerified: boolean;
	/** 近くの店舗の予算の中央値。5 店舗に満たなければ null（どの店舗の額か分かってしまうため） */
	market: { medianMinor: number; stores: number } | null;
	/** 注目の料理として選べる、公開中の料理 */
	menuItems: { id: string; name: string; sectionName: string | null }[];
	today: string;
	currency: string;
};
/** 見た人が 5 人に満たないときは、表示と見た人の数を null にする */
export type CampaignFigures = {
	posts: number;
	impressions: number | null;
	viewers: number | null;
	saves: number;
} & Record<RewardKind, number>;
export type CampaignPost = {
	dishMediaId: string;
	dishName: string;
	createdMs: number;
	thumbnailUrl: string | null;
} & Record<RewardKind, number>;
export type CampaignDetail = CampaignSummary & {
	message: string | null;
	focusItems: { id: string; name: string }[];
	/** 作成したときの規則。後から規則が変わっても、この募集の計算は変わらない */
	rule: CampaignRule;
	money: AdsMoneyMode;
	/** 投稿者への報酬の総額の上限 */
	poolMinor: number;
	reviewNote: string | null;
	demands: CampaignDemand[];
	/** 始まる前は null */
	figures: CampaignFigures | null;
	postList: CampaignPost[];
	/** 精算の結果。確定してから出す。確定の後に成果を除外した場合は、変更後の額と、変更した日時を送る */
	settlement: { distributedMinor: number; refundMinor: number; confirmedMs: number; adjustedMs: number | null } | null;
	/** 精算する予定の日 */
	settlesOn: string;
	today: string;
};

// ---- 運営 ----

export const campaignReviewInput = z
	.object({ lockNo, isApproved: z.boolean(), note: optionalTextSchema(500) })
	// 差し戻しは、何を変えればよいかを必ず書く
	.refine(({ isApproved, note }) => isApproved || note !== null, { path: ["note"], message: "required" });
export const adminCampaignListInput = z.intersection(
	pageInput,
	z.object({ status: queryList(CAMPAIGN_STATUSES).optional() }),
);
export type AdminCampaign = CampaignSummary & { storeName: string; organizationName: string; submittedMs: number };
export type AdminCampaignList = { items: AdminCampaign[]; nextCursor: string | null; money: AdsMoneyMode };
export type AdminOutcome = {
	id: string;
	kind: RewardKind;
	dishMediaId: string;
	dishName: string;
	atMs: number;
	reason: InvalidReason | null;
	/** 運営が除外したもの。元に戻せる */
	isRemovedByOperator: boolean;
};
export type AdminCampaignDetail = AdminCampaign & {
	message: string | null;
	focusItems: { id: string; name: string }[];
	demands: CampaignDemand[];
	reviewNote: string | null;
	postCount: number;
	outcomes: AdminOutcome[];
	/** 精算を確定できるようになる日 */
	settlesOn: string;
	/** 確定する前は、いま確定した場合の結果。確定した後は、確定時の内容から、除外した成果の分を減らした結果 */
	preview: Pick<Settlement, "poolMinor" | "distributedMinor" | "refundMinor"> & {
		posts: { dishMediaId: string; dishName: string; points: number; amountMinor: number }[];
	};
	confirmedMs: number | null;
};

export type PayoutBatch = {
	id: string;
	/** 締めた月の初日 */
	periodStart: string;
	/** approved は承認済みで、振込予定日を待っている */
	status: "draft" | "approved" | "processing" | "done" | "failed";
	/** 振込予定日 */
	payoutOn: string;
	creators: number;
	/** 報酬の額・投稿者が負担する振込手数料・銀行へ入金する額の合計 */
	grossMinor: number;
	feeMinor: number;
	netMinor: number;
	failed: number;
	currency: string;
	approvedMs: number | null;
};
export type PayoutBatches = { items: PayoutBatch[]; money: AdsMoneyMode };

// ---- 投稿者 ----

/** 店舗を選んだとき・募集の一覧で見せる内容。投稿者ごとの見込み額は約束になるため送らず、店舗の総額だけを示す */
export type OpenCampaign = {
	id: string;
	restaurantId: string;
	restaurantName: string;
	title: string;
	message: string | null;
	focusItems: string[];
	endsOn: string;
	/** 店舗がこの募集に使う広告原資の総額 */
	budgetMinor: number;
	currency: string;
};
export type OpenCampaignList = { items: OpenCampaign[] };
/** 投稿の画面で案内する募集と、本人の登録の状態。店舗の関係者は報酬の対象外だが、投稿には «PR» と表示する */
export type RestaurantCampaign = {
	/** 参加できる募集。受け付けの停止中は null */
	campaign: OpenCampaign | null;
	/** いま投稿すると «PR» と表示されるか。募集の期間中は、受け付けの停止中も true */
	isSponsored: boolean;
	account: RewardAccountState;
	isStoreMember: boolean;
};

/** 投稿するときに送る、参加する募集。`isOptedOut` は «報酬を受け取らない» を選んだとき */
export type PostCampaignInput = { id: string; isOptedOut: boolean };

/**
 * 投稿者が登録のときに同意する «報酬の条件» の版。
 * 条件の文言を変えたら上げる。数値（分配率・振込日・手数料など）の変更は、規則の版の比較で判定する。
 * どちらが変わっても、同意し直すまで、報酬は翌月へ繰り越す。
 */
export const REWARD_TERMS_VERSION = "2026-12-25-2";
export const rewardAccountInput = z.object({
	/** 18 歳以上であること・日本に住んでいることを、本人が確認する。どちらも true でなければ登録できない */
	isAdult: z.literal(true),
	residentCountry: z.literal("JP"),
	termsVersion: z.literal(REWARD_TERMS_VERSION),
	/** 画面に表示した条件の、規則の版。登録までに変わっていたら断り、新しい条件を表示し直す */
	ruleVersion: z.number().int(),
});
export type RewardAccountState = "none" | "incomplete" | "active" | "suspended";
export type RewardItem = {
	campaignId: string;
	restaurantName: string;
	dishMediaId: string;
	dishName: string;
	endsOn: string;
	/** running: 募集中・成果の確認中、confirmed: 確定、paid: 支払い済み、none: 報酬なしで終わった */
	state: "running" | "confirmed" | "paid" | "none";
	counts: Record<RewardKind, number>;
	/** 確定するまで null（見込みの額は変わるので見せない） */
	amountMinor: number | null;
	/** 確定した後に取り消した額 */
	reversedMinor: number;
};
export type RewardPayout = {
	periodStart: string;
	grossMinor: number;
	feeMinor: number;
	taxMinor: number;
	netMinor: number;
	status: "pending" | "paid" | "failed";
};
/** 規則の版で変わる条件。画面の文言に数値を固定しない */
export type RewardTerms = PayoutRule & {
	/** 規則の版。登録のときに送り返す */
	ruleVersion: number;
	/** 広告原資のうち、投稿者に分配する割合の上限 */
	creatorRateBp: number;
	/** 投稿者 1 名が受け取れる割合の上限（分配の総額に対する割合）。超えた分は、ほかの投稿者へ配分し直す */
	capPerCreatorBp: number | null;
	/** 成果 1 件あたりの点数。報酬は、点数の割合で分配する */
	weights: RewardWeights;
};
export type MyRewards = {
	/** 投稿の募集を利用できる利用者か。false なら画面の入口を出さない */
	isAvailable: boolean;
	money: AdsMoneyMode;
	account: RewardAccountState;
	currency: string;
	/** 確定した報酬のうち、まだ支払っていない額 */
	unpaidMinor: number;
	/** 次回の振込。最低額に満たない・登録が済んでいないときは null で、報酬は翌月へ繰り越す */
	nextPayout: (PayoutSplit & { grossMinor: number }) | null;
	/** 次回の振込の予定日。条件が登録されていないとき・予定日を過ぎても手続きが済んでいないときは null */
	nextPayoutOn: string | null;
	/** null なら、条件が登録されていないので、報酬の振込は始まっていない */
	terms: RewardTerms | null;
	items: RewardItem[];
	payouts: RewardPayout[];
};
