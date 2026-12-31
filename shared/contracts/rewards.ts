/**
 * #2280 報酬のある店舗の表示に使う型。画面は、この型の応答だけに依存する。
 *
 * - 地図に重ねる店舗: `GET /v1/reward-stores`
 * - 1 店舗の報酬: `GET /v1/restaurants/:id/reward`
 *
 * 【設計】店舗の並びと件数の範囲は、報酬の額で決めない（表示順を販売しない）。
 */
export type RewardOffer = {
	/** 投稿した人への報酬の合計。通貨の最小単位 */
	totalMinor: number;
	currency: string;
	/** 集計が終わる時刻。残りの日数は画面で数える */
	endsMs: number;
	/** 応援 1 件を集計する日数。仕組みの説明に表示する */
	periodDays: number;
};

export type RewardStore = {
	restaurant: { id: string; name: string; latitude: number; longitude: number };
	/** 料理の投稿（`dish_media`）のサムネイル。投稿の無い店舗は null */
	thumbnailUrl: string | null;
	reward: RewardOffer;
};

/** エリアの指定は、記録のピン（`map-pins`）と同じ `lat`・`lng`・`radius` */
export type RewardStoreList = { items: RewardStore[] };

/** 報酬の無い店舗は null */
export type RestaurantReward = { reward: RewardOffer | null };

// ---- 投稿した人の報酬（マイページの「投稿の報酬」）。金額は通貨の最小単位、日付は YYYY-MM-DD ----

export type OutcomeKind = "map_open" | "reservation" | "visit";

/**
 * `GET /v1/reward-rules`。計算の方法に表示する値。
 *
 * 【設計】割合・点数・最低額を画面のコードに書かない。アプリを配信し直さずに変えられるよう、応答の値だけを表示する。
 */
export type RewardRules = {
	currency: string;
	/** 応援額のうち、投稿した人への報酬にする割合。1 万分の 1 の整数で、1 円未満は切り捨てる（supports.ts と同じ） */
	creatorRateBp: number;
	/** 応援 1 件を集計する日数 */
	periodDays: number;
	/** 成果 1 件の点数。予約と来店は、予約台帳を使っている店舗だけで数える */
	points: Record<OutcomeKind, number>;
	/** 例に使う応援額 */
	exampleSupportMinor: number;
};

/** 振込の条件。毎月末に締める */
export type PayoutTerms = {
	currency: string;
	/** 振り込む最低額。確定した報酬がこの額に達するまで、翌月へ繰り越す */
	minPayoutMinor: number;
	/** 締めた月の翌月の振込日 */
	payoutDay: number;
	/** 最低額を振り込むときの、振込手数料の見込み。手数料は報酬から差し引く（投稿した人の負担） */
	minPayoutFeeMinor: number;
};

/** `GET /v1/users/me/post-rewards/summary`。マイページの 2 行に添える、現在の状態 */
export type RewardSummary = {
	currency: string;
	/** 応援中の店舗の数 */
	supportingStoreCount: number;
	/** 確定した報酬のうち、まだ振り込んでいない額 */
	confirmedMinor: number;
};

/** running: 集計中（額は見込み）、confirmed: 確定、paid: 振込済み */
export type PostRewardState = "running" | "confirmed" | "paid";

/** 報酬の対象になった自分の投稿 1 件 */
export type PostReward = {
	dishMediaId: string;
	dishName: string;
	restaurantName: string;
	/** 投稿のサムネイル。削除した投稿では null */
	thumbnailUrl: string | null;
	/** 応援が複数あるときは、1 件でも集計中なら running */
	state: PostRewardState;
	/** 応援が複数あるときは合計 */
	amountMinor: number;
	/** 集計が終わる時刻。応援が複数あるときは、いちばん早いもの */
	endsMs: number;
};
/** `GET /v1/users/me/post-rewards/posts?cursor=`。2 ページ目から */
export type PostRewardList = { items: PostReward[]; nextCursor: string | null };

/** 振込先。口座番号は末尾の 4 桁だけを返す */
export type PayoutAccount = { bankName: string; last4: string };

/** `GET /v1/users/me/post-rewards` */
export type MyPostRewards = {
	currency: string;
	/** 確定した報酬のうち、まだ振り込んでいない額 */
	confirmedMinor: number;
	/** 次の振込。最低額に達していないときは null。amountMinor は、手数料を差し引いた、口座に届く額の見込み */
	nextPayout: { on: string; amountMinor: number; feeMinor: number } | null;
	payoutTerms: PayoutTerms;
	/** 未登録のときは null */
	payoutAccount: PayoutAccount | null;
	/** 投稿した店舗への応援のうち、集計の期間が今月に重なるものの合計 */
	monthSupportMinor: number;
	posts: PostRewardList;
};

/** 応援 1 件からの報酬 */
export type RewardShare = {
	id: string;
	state: PostRewardState;
	/** この店舗へ投稿した人で分ける、報酬の合計 */
	poolMinor: number;
	/** この投稿の成果。予約台帳を使っていない店舗では、地図だけを返す */
	outcomes: { kind: OutcomeKind; count: number; pointsEach: number }[];
	/** 対象の投稿すべての点数の合計 */
	totalPoints: number;
	/** 集計中は見込み。端数の割り当てを含むため、画面では計算し直さない */
	amountMinor: number;
	/** 集計の終了日 */
	endsOn: string;
	/** 報酬が確定する日 */
	confirmsOn: string;
	/** 振込日。振込が決まるまで null */
	paysOn: string | null;
};
/** `GET /v1/users/me/post-rewards/posts/:dishMediaId` */
export type PostRewardDetail = PostReward & {
	currency: string;
	payoutTerms: PayoutTerms;
	/** 集計の終了日の新しい順 */
	shares: RewardShare[];
};

/** `GET /v1/users/me/post-rewards/supports?month=2027-01`。投稿した店舗への応援 */
export type PostedStoreSupports = {
	/** YYYY-MM */
	month: string;
	/** 前の月へ戻れる限度。応援のある、いちばん古い月 */
	oldestMonth: string;
	currency: string;
	totalMinor: number;
	items: {
		restaurantId: string;
		restaurantName: string;
		/** 料理の投稿のサムネイル */
		thumbnailUrl: string | null;
		/** 応援額の合計 */
		supportMinor: number;
		reward: RewardOffer;
	}[];
};

/** pending: 振込待ち、paid: 振込済み、failed: 振り込めなかった */
export type RewardPayoutStatus = "pending" | "paid" | "failed";
/** `GET /v1/users/me/post-rewards/payouts`。新しい順 */
export type RewardPayoutList = {
	items: {
		id: string;
		/** 振込日（予定を含む） */
		on: string;
		/** 手数料を差し引いた、口座に届く額 */
		amountMinor: number;
		/** 差し引いた手数料。amountMinor との合計が、確定した報酬の額 */
		feeMinor: number;
		currency: string;
		status: RewardPayoutStatus;
	}[];
	payoutTerms: PayoutTerms;
};

/** `GET /v1/users/me/payout-account` */
export type PayoutAccountStatus = { account: PayoutAccount | null; payoutTerms: PayoutTerms };
/**
 * `POST /v1/users/me/payout-account/registrations`。決済会社の登録のページを、本人に結び付けて発行する。
 *
 * 【設計】口座番号は決済会社のページだけで入力し、アプリと当社の API は受け取らない。
 */
export type PayoutAccountRegistration = { url: string };
