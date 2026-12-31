import type { MyDishPin } from "@shared/api/v1/res";
import type { RewardStore } from "@shared/contracts/rewards";
import { hasRecord, mergeRewardStores } from "./mapPins";

const pin = (id: string) =>
	({
		restaurant: { id, name: id, latitude: 35, longitude: 139 },
		counts: { want: 1, eaten: 0 },
		representativeThumbnailUrl: `${id}.jpg`,
		isOwnMediaDeleted: false,
	}) as unknown as MyDishPin;
const store = (id: string, thumbnailUrl: string | null = null): RewardStore => ({
	restaurant: { id, name: id, latitude: 35, longitude: 139 },
	thumbnailUrl,
	reward: { totalMinor: 1234, currency: "JPY", endsMs: 1, periodDays: 30 },
});

it("記録のある店舗は 1 つのピンにまとめ、記録の写真と件数を残す", () => {
	const merged = mergeRewardStores([pin("a"), pin("b")], [store("b", "other.jpg")]);
	expect(merged).toHaveLength(2);
	expect(merged[0].reward).toBeUndefined();
	expect(merged[1]).toMatchObject({
		representativeThumbnailUrl: "b.jpg",
		counts: { want: 1, eaten: 0 },
		reward: { totalMinor: 1234 },
	});
});

it("記録の無い店舗は後ろに足し、記録のある店舗と区別できる", () => {
	const merged = mergeRewardStores([pin("a")], [store("c"), store("a")]);
	expect(merged.map(({ restaurant }) => restaurant.id)).toEqual(["a", "c"]);
	expect(merged.map(hasRecord)).toEqual([true, false]);
	expect(merged[1].representativeThumbnailUrl).toBeNull();
});

it("報酬のある店舗が無いときは、同じ配列を返す（ピンを作り直さない）", () => {
	const pins = [pin("a")];
	expect(mergeRewardStores(pins, [])).toBe(pins);
});
