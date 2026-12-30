import type { MyDishPin } from "@shared/api/v1/res";
import type { RewardOffer, RewardStore } from "@shared/contracts/rewards";

/**
 * #2280 地図に出す店舗。自分の記録がある店舗（`MyDishPin`）と、報酬のある店舗を同じ形で扱う。
 * 記録の無い店舗は `counts` が両方 0 になる。
 */
export type MyDishMapPin = Pick<MyDishPin, "counts" | "representativeThumbnailUrl" | "isOwnMediaDeleted"> & {
	restaurant: Pick<MyDishPin["restaurant"], "id" | "name" | "latitude" | "longitude" | "imageUrls">;
	reward?: RewardOffer;
};

export const hasRecord = ({ counts }: MyDishMapPin): boolean => counts.want + counts.eaten > 0;

/**
 * 記録のピンに、報酬のある店舗を重ねる。同じ店舗は 1 つのピンにまとめ、記録の無い店舗は後ろに足す。
 * 報酬のある店舗が無いときは、受け取った配列をそのまま返す（地図のピンを作り直さない）。
 */
export function mergeRewardStores(pins: MyDishPin[], stores: readonly RewardStore[]): MyDishMapPin[] {
	if (stores.length === 0) return pins;
	const rewards = new Map(stores.map(({ restaurant, reward }) => [restaurant.id, reward]));
	const recordedIds = new Set(pins.map(({ restaurant }) => restaurant.id));
	return [
		...pins.map((pin): MyDishMapPin => {
			const reward = rewards.get(pin.restaurant.id);
			return reward ? { ...pin, reward } : pin;
		}),
		...stores
			.filter(({ restaurant }) => !recordedIds.has(restaurant.id))
			.map(({ restaurant, thumbnailUrl, reward }) => ({
				restaurant,
				counts: { want: 0, eaten: 0 },
				// 料理の投稿の無い店舗は、写真の無いピンのままとする
				representativeThumbnailUrl: thumbnailUrl,
				isOwnMediaDeleted: false,
				reward,
			})),
	];
}
