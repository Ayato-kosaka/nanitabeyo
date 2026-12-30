import type { MySupports, StartedSupport, StartSupport, SupportForm, SupportResult } from "@shared/contracts/supports";
import { useMemo } from "react";
import { useAPICall } from "@/hooks/useAPICall";

const MINE = "v1/users/me/supports";

/** 応援の API（shared/contracts/supports.ts）を呼ぶ所 */
export function useSupportsApi() {
	const { callBackend } = useAPICall();
	return useMemo(() => {
		const get = <R>(endpoint: string, signal?: AbortSignal) =>
			callBackend<Record<string, never>, R>(endpoint, { method: "GET", requestPayload: {}, signal });
		return {
			form: (restaurantId: string, signal?: AbortSignal) =>
				get<SupportForm>(`v1/restaurants/${encodeURIComponent(restaurantId)}/support`, signal),
			start: (restaurantId: string, support: StartSupport) =>
				callBackend<StartSupport, StartedSupport>(`v1/restaurants/${encodeURIComponent(restaurantId)}/supports`, {
					method: "POST",
					requestPayload: support,
				}),
			mine: (signal?: AbortSignal) => get<MySupports>(MINE, signal),
			result: (supportId: string, signal?: AbortSignal) =>
				get<SupportResult>(`${MINE}/${encodeURIComponent(supportId)}`, signal),
		};
	}, [callBackend]);
}
