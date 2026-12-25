import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, expect, it, vi } from "vitest";
import { ApiError } from "../../../lib/api";
import { useMemoServer } from "./useMemoServer";

const line = vi.hoisted(() => ({ connection: "online" }));
const fetchApi = vi.hoisted(() => vi.fn());
vi.mock("../../../offline", () => ({ useSyncStatus: () => line }));
vi.mock("../../../lib/store", () => ({ useStore: () => ({ store: { id: "s1" }, isDemo: false }) }));
vi.mock("../../../lib/api", async (load) => ({ ...(await load<object>()), apiFetch: fetchApi }));

const open = () => {
	const client = new QueryClient();
	const wrapper = ({ children }: { children: ReactNode }) => (
		<QueryClientProvider client={client}>{children}</QueryClientProvider>
	);
	return renderHook(() => useMemoServer(), { wrapper });
};
beforeEach(() => {
	fetchApi.mockReset();
	line.connection = "online";
});

it("通信の切断中は設定が分からないことを示し、接続の回復後に取得する", async () => {
	line.connection = "line_down";
	fetchApi.mockResolvedValue({ recording: "on", hasCompletion: false });
	const { result, rerender } = open();
	expect(result.current.recording).toBe("unknown");
	expect(fetchApi).not.toHaveBeenCalled();
	line.connection = "online";
	rerender();
	await waitFor(() => expect(result.current.recording).toBe("on"));
	// 取得した後に切断されても、設定を保持する
	line.connection = "line_down";
	rerender();
	expect(result.current.recording).toBe("on");
});

it("取得している間は録音のボタンを出さず、取得できなければ分からないことを示す", async () => {
	fetchApi.mockRejectedValue(new ApiError({ kind: "server" }));
	const { result } = open();
	expect(result.current.recording).toBe("off");
	await waitFor(() => expect(result.current.recording).toBe("unknown"));
});
