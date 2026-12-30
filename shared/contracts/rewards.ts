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
