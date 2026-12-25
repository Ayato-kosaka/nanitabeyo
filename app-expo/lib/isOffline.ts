import type { ApiError } from "@/hooks/useAPICall";

/**
 * 端末がインターネットに接続されていないために失敗したか。
 * 時間内に応答が無かった場合（`timedOut`）は接続の問題とは限らないため、サーバーの失敗と同じ扱いにする
 */
export const isOffline = (error: unknown): boolean => {
	const { code, timedOut } = (typeof error === "object" && error !== null ? error : {}) as Partial<ApiError>;
	return code === "network_error" && !timedOut;
};
