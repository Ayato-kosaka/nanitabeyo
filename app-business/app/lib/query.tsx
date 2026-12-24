import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { isApiError } from "./api";
import { onBeforeSignOut } from "./session";

/**
 * 管理画面の読み書き（顧客・メニュー・設定・分析）は TanStack Query で持つ。台帳だけは app/offline を使う。
 * 答えは端末に残さない。ログアウトで全部捨てる。
 */
export function ApiProvider({ children }: { children: ReactNode }) {
	const [client] = useState(() => {
		const created = new QueryClient({
			defaultOptions: {
				queries: {
					staleTime: 30_000,
					// 通信の失敗は apiFetch が 1 回送り直している。ここで重ねない
					retry: (count, error) => count < 1 && isApiError(error) && error.kind === "server",
					refetchOnWindowFocus: true,
				},
				mutations: { retry: false },
			},
		});
		onBeforeSignOut(() => created.clear());
		return created;
	});
	return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}
