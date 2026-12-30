import React, { act } from "react";
import TestRenderer from "react-test-renderer";
import type { RewardOffer, RewardStore } from "@shared/contracts/rewards";
import { useRestaurantReward, useRewardStores, useRewardsEnabled } from "./useRewards";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let mockFlag = "true";
const mockListeners = new Set<() => void>();
jest.mock("@/lib/remoteConfig", () => ({
	getRemoteConfig: () => ({ v1_rewards_enabled: mockFlag }),
	subscribeRemoteConfig: (listener: () => void) => {
		mockListeners.add(listener);
		return () => mockListeners.delete(listener);
	},
}));
const mockCallBackend = jest.fn();
jest.mock("@/hooks/useAPICall", () => ({ useAPICall: () => ({ callBackend: mockCallBackend }) }));
jest.mock("@/contexts/AuthProvider", () => ({ useAuth: () => ({ user: null }) }));

const DAY = 86_400_000;
const offer = (days: number): RewardOffer => ({ totalMinor: 1234, currency: "JPY", endsMs: Date.now() + days * DAY });
const store = (id: string, days: number): RewardStore => ({
	restaurant: { id, name: id, latitude: 35, longitude: 139 },
	thumbnailUrl: null,
	reward: offer(days),
});

const trees: TestRenderer.ReactTestRenderer[] = [];
async function renderHook<P extends object, R>(hook: (props: P) => R, initial: NoInfer<P>) {
	const seen: { current: R } = { current: undefined as R };
	const Probe = (props: P) => {
		seen.current = hook(props);
		return null;
	};
	let tree!: TestRenderer.ReactTestRenderer;
	await act(async () => {
		tree = TestRenderer.create(<Probe {...initial} />);
	});
	trees.push(tree);
	return {
		seen,
		rerender: (props: P) =>
			act(async () => {
				tree.update(<Probe {...props} />);
			}),
	};
}

beforeEach(() => {
	mockFlag = "true";
	mockCallBackend.mockReset();
});
afterEach(async () => {
	await act(async () => trees.splice(0).forEach((tree) => tree.unmount()));
});

const stores = ({ isShown, area = null }: { isShown: boolean; area?: Parameters<typeof useRewardStores>[1] }) =>
	useRewardStores(isShown, area);
const restaurant = ({ id }: { id: string | undefined }) => useRestaurantReward(id);

describe("公開の切り替え", () => {
	it("公開していない間は、問い合わせも表示もしない", async () => {
		mockFlag = "false";
		const list = await renderHook(stores, { isShown: true });
		const one = await renderHook(restaurant, { id: "a" });
		expect(mockCallBackend).not.toHaveBeenCalled();
		expect(list.seen.current).toEqual([]);
		expect(one.seen.current).toBeNull();
	});

	it("設定が描画の後に届いても、反映する", async () => {
		mockFlag = "false";
		const { seen } = await renderHook(useRewardsEnabled, {});
		expect(seen.current).toBe(false);
		mockFlag = "true";
		await act(async () => mockListeners.forEach((listener) => listener()));
		expect(seen.current).toBe(true);
	});
});

describe("地図に重ねる店舗", () => {
	it("期間が終わった店舗を除く", async () => {
		mockCallBackend.mockResolvedValue({ items: [store("open", 3), store("ended", -1)] });
		const { seen } = await renderHook(stores, { isShown: true });
		expect(seen.current.map(({ restaurant: { id } }) => id)).toEqual(["open"]);
	});

	it("店舗か報酬の項目が無い要素は、その要素だけを除く", async () => {
		const { restaurant: _restaurant, ...noRestaurant } = store("no-restaurant", 3);
		const { reward: _reward, ...noReward } = store("no-reward", 3);
		mockCallBackend.mockResolvedValue({ items: [noRestaurant, noReward, null, store("open", 3)] });
		const { seen } = await renderHook(stores, { isShown: true });
		expect(seen.current.map(({ restaurant: { id } }) => id)).toEqual(["open"]);
	});

	it("404 は、エラーとして記録しない（報酬の API に未対応のサーバー）", async () => {
		mockCallBackend.mockResolvedValue({ items: [] });
		await renderHook(stores, { isShown: true });
		await renderHook(restaurant, { id: "a" });
		for (const [, options] of mockCallBackend.mock.calls) expect(options.expectedStatuses).toEqual([404]);
		expect(mockCallBackend).toHaveBeenCalledTimes(2);
	});

	it("切り替えをオフにすると空になる", async () => {
		mockCallBackend.mockResolvedValue({ items: [store("open", 3)] });
		const { seen, rerender } = await renderHook(stores, { isShown: true });
		expect(seen.current).toHaveLength(1);
		await rerender({ isShown: false });
		expect(seen.current).toEqual([]);
	});

	it("確定したエリアで問い合わせ直す", async () => {
		mockCallBackend.mockResolvedValue({ items: [] });
		const { rerender } = await renderHook(stores, { isShown: true });
		await rerender({ isShown: true, area: { lat: 35, lng: 139, radius: 500 } });
		expect(mockCallBackend.mock.calls.map(([path, { requestPayload }]) => [path, requestPayload])).toEqual([
			["v1/reward-stores", {}],
			["v1/reward-stores", { lat: 35, lng: 139, radius: 500 }],
		]);
	});

	it.each([
		["API が未対応", () => Promise.reject({ status: 404 })],
		["応答の形が違う", () => Promise.resolve({})],
	])("%s のときは空のまま動く", async (_name, respond) => {
		mockCallBackend.mockImplementation(respond);
		const { seen } = await renderHook(stores, { isShown: true });
		expect(seen.current).toEqual([]);
	});
});

describe("1 店舗の報酬", () => {
	it("報酬の無い店舗・期間の終了後・取得できないときは null", async () => {
		mockCallBackend.mockResolvedValueOnce({ reward: null });
		expect((await renderHook(restaurant, { id: "none" })).seen.current).toBeNull();
		mockCallBackend.mockResolvedValueOnce({ reward: offer(-1) });
		expect((await renderHook(restaurant, { id: "ended" })).seen.current).toBeNull();
		mockCallBackend.mockRejectedValueOnce({ status: 404 });
		expect((await renderHook(restaurant, { id: "missing" })).seen.current).toBeNull();
	});

	it("店舗を替えた直後に、前の店舗の報酬を出さない", async () => {
		mockCallBackend.mockResolvedValueOnce({ reward: offer(3) });
		const { seen, rerender } = await renderHook(restaurant, { id: "a" });
		expect(seen.current).not.toBeNull();
		mockCallBackend.mockReturnValueOnce(new Promise(() => {}));
		await rerender({ id: "b" });
		expect(seen.current).toBeNull();
	});
});
