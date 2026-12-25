import { act } from "react";
import TestRenderer from "react-test-renderer";
import { useHold, type HoldChoice } from "@/features/booking/hooks/useHold";
import type { BookingApi } from "@/features/booking/hooks/useBookingApi";

let mockCount = 0;
jest.mock("expo-crypto", () => ({ randomUUID: () => `hold-${++mockCount}` }));

/** フックを 1 つだけ描き、いまの返り値を読めるようにする */
function renderHook<T>(use: () => T) {
	const result = {} as { current: T };
	const Probe = () => {
		result.current = use();
		return null;
	};
	let tree!: TestRenderer.ReactTestRenderer;
	act(() => {
		tree = TestRenderer.create(<Probe />);
	});
	return { result, unmount: () => act(() => tree.unmount()) };
}

const CHOICE: HoldChoice = {
	startMs: 1,
	partySize: 2,
	childCount: 0,
	seatTypeId: null,
	courses: [],
	isShortStay: false,
};
const ORIGIN = { sourceDishMediaId: null, referredFromStoreId: null };
const refusal = (errorCode: string, status: number) => Object.assign(new Error(errorCode), { errorCode, status });
const heldFor = (minutes: number, token = "t") => ({ token, expiresMs: Date.now() + minutes * 60_000 });
const apiOf = (over: object) =>
	({
		hold: jest.fn(),
		changeHold: jest.fn(),
		releaseHold: jest.fn().mockResolvedValue({}),
		...over,
	}) as unknown as jest.Mocked<BookingApi>;

beforeAll(() => {
	(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

describe("仮押さえ", () => {
	it("選び直しても、同じ押さえを動かす", async () => {
		const api = apiOf({
			hold: jest.fn().mockResolvedValue(heldFor(10)),
			changeHold: jest.fn().mockResolvedValue(heldFor(10)),
		});
		const { result } = renderHook(() => useHold(api, "store-a", ORIGIN));
		await act(async () => void (await result.current.take(CHOICE)));
		await act(async () => void (await result.current.take({ ...CHOICE, startMs: 2 })));
		expect(api.hold).toHaveBeenCalledTimes(1);
		expect(api.changeHold).toHaveBeenCalledWith("t", { ...CHOICE, startMs: 2 });
		expect(api.releaseHold).not.toHaveBeenCalled();
	});

	it("画面を離れると手放す。すぐに開き直しても、手放し終えるまで次の席を取らない", async () => {
		let finish = () => {};
		const api = apiOf({
			hold: jest.fn().mockResolvedValue(heldFor(10)),
			releaseHold: jest.fn(() => new Promise<void>((resolve) => (finish = resolve))),
		});
		const first = renderHook(() => useHold(api, "store-a", ORIGIN));
		await act(async () => void (await first.result.current.take(CHOICE)));
		first.unmount();
		expect(api.releaseHold).toHaveBeenCalledWith("t");

		const second = renderHook(() => useHold(api, "store-a", ORIGIN));
		expect(second.result.current.hold).toBeNull();
		let taking!: Promise<unknown>;
		await act(async () => void (taking = second.result.current.take(CHOICE)));
		expect(api.hold).toHaveBeenCalledTimes(1);
		await act(async () => {
			finish();
			await taking;
		});
		expect(api.hold).toHaveBeenCalledTimes(2);
	});

	it("確保の返事を待つ間に画面を離れた場合も、手放す", async () => {
		let arrive!: (value: object) => void;
		const api = apiOf({ hold: jest.fn(() => new Promise((resolve) => (arrive = resolve))) });
		const { result, unmount } = renderHook(() => useHold(api, "store-a", ORIGIN));
		let taking!: Promise<unknown>;
		await act(async () => void (taking = result.current.take(CHOICE)));
		unmount();
		expect(api.releaseHold).not.toHaveBeenCalled();
		await act(async () => {
			arrive(heldFor(10));
			await taking;
		});
		expect(api.releaseHold).toHaveBeenCalledWith("t");
	});

	it("予約が決まった席は、画面を離れても手放さない", async () => {
		const api = apiOf({ hold: jest.fn().mockResolvedValue(heldFor(10)) });
		const { result, unmount } = renderHook(() => useHold(api, "store-a", ORIGIN));
		await act(async () => void (await result.current.take(CHOICE)));
		act(() => result.current.drop());
		unmount();
		expect(api.releaseHold).not.toHaveBeenCalled();
	});

	it("押さえが切れていたら、新しく取る", async () => {
		const api = apiOf({ hold: jest.fn().mockResolvedValue(heldFor(-1)) });
		const { result } = renderHook(() => useHold(api, "store-b", ORIGIN));
		await act(async () => void (await result.current.take(CHOICE)));
		await act(async () => void (await result.current.take(CHOICE)));
		expect(api.hold).toHaveBeenCalledTimes(2);
		expect(api.changeHold).not.toHaveBeenCalled();
	});

	it("動かす先が埋まっていたら、いまの押さえを残したまま伝える", async () => {
		const api = apiOf({
			hold: jest.fn().mockResolvedValue(heldFor(10)),
			changeHold: jest.fn().mockRejectedValue(refusal("full", 409)),
		});
		const { result } = renderHook(() => useHold(api, "store-c", ORIGIN));
		await act(async () => void (await result.current.take(CHOICE)));
		await act(async () => {
			await expect(result.current.take({ ...CHOICE, startMs: 9 })).rejects.toThrow("full");
		});
		expect(result.current.hold?.choice.startMs).toBe(1);
		expect(api.hold).toHaveBeenCalledTimes(1);
	});
});
