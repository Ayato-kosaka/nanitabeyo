import type { StoreActionInput } from "@shared/contracts/analytics";
import { useCallback } from "react";
import { useAPICall } from "@/hooks/useAPICall";

/**
 * #2194 店のページの表示と、地図・電話・サイトを開いたことを店の分析へ送る。
 *
 * 【設計】結果を待たず、失敗しても何も出さない。記録のために、電話や地図が開くのを遅らせない。
 * 同じ人の同じ操作を 1 日 1 回にまとめるのは API の側なので、ここでは数えない。
 */
export function useStoreActionLog() {
	const { callBackend } = useAPICall();
	return useCallback(
		async (restaurantId: string, input: StoreActionInput) => {
			try {
				await callBackend<StoreActionInput, void>(`v1/restaurants/${encodeURIComponent(restaurantId)}/actions`, {
					method: "POST",
					requestPayload: input,
					// アプリが API より先に配られている間は 404 になる
					expectedStatuses: [404, 429],
				});
			} catch {
				// 返事に本文が無い（204）ので、成功してもここへ来る。通信の失敗は useAPICall が記録する
			}
		},
		[callBackend],
	);
}
