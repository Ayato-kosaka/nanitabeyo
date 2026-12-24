import { act } from "react";
import TestRenderer from "react-test-renderer";
import { useStoreActionLog } from "@/features/restaurant/hooks/useStoreActionLog";

const mockCallBackend = jest.fn();
jest.mock("@/hooks/useAPICall", () => ({ useAPICall: () => ({ callBackend: mockCallBackend }) }));

function hook() {
	let log!: ReturnType<typeof useStoreActionLog>;
	const Probe = () => {
		log = useStoreActionLog();
		return null;
	};
	act(() => void TestRenderer.create(<Probe />));
	return log;
}

beforeAll(() => {
	(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});
beforeEach(() => jest.clearAllMocks());

describe("#2194 店の分析へ送る操作", () => {
	it("種類・場所・投稿だけを送る", async () => {
		mockCallBackend.mockResolvedValue(undefined);
		await hook()("r-1", { action: "phone_call", place: "store_page", dishMediaId: "d-1" });
		expect(mockCallBackend).toHaveBeenCalledWith(
			"v1/restaurants/r-1/actions",
			expect.objectContaining({
				method: "POST",
				requestPayload: { action: "phone_call", place: "store_page", dishMediaId: "d-1" },
			}),
		);
	});

	it("送れなくても、呼んだ側へ例外を返さない", async () => {
		mockCallBackend.mockRejectedValue({ code: "network_error" });
		await expect(hook()("r-1", { action: "map_open", place: "map" })).resolves.toBeUndefined();
	});
});
