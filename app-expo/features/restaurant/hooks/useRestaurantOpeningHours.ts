/*
#1666 店舗詳細に出す «通常の 1 週間の営業時間» を取ってくる。

## ⚠️ なぜ取得を «画面» 側に置き、表示コンポーネントに置かないのか

最初は `RestaurantOpeningHours` の中で `useAPICall` を呼んでいたが、それだと
**`SelectedRestaurantDetails` の import グラフに `useAPICall` → `AuthProvider` →
`lib/supabase` が入る**。`lib/supabase` は import した瞬間に `Env.SUPABASE_URL` を
検証して throw するので、この画面を描く既存テスト 3 本が
`supabaseUrl is required.` で **suite ごと落ちた**（描画の中身とは無関係に）。

データ取得は画面（`app/[locale]/restaurant/[restaurantId].tsx`）が持ち、
表示コンポーネントは受け取った値を描くだけにする。店の実体（`restaurantEntry`）が
すでにそうなっているので、同じ形に揃うことになる。
*/
import { useEffect } from "react";
import { useLoad } from "@/features/booking/hooks/useLoad";
import { isNotFound } from "@/features/booking/lib/problem";
import { useAPICall } from "@/hooks/useAPICall";
import { useLogger } from "@/hooks/useLogger";
import { toErrorLogMessage } from "@/lib/errorMessage";
import type { GetRestaurantOpeningHoursResponse } from "@shared/api/v1/res";

export type OpeningHoursState = {
	/**
	 * 取れていないあいだ・取れなかったときは `null`。
	 * 表示側は «欄ごと出さない» ので、読み込み中の骨組みも出さない
	 * （あるかどうか分からないものの場所を先に空けない）。
	 */
	hours: GetRestaurantOpeningHoursResponse | null;
	/** 通信・サーバーの問題で取れなかった。画面は、店舗のほかの情報の失敗とまとめて 1 か所に示す */
	hasFailed: boolean;
	reload: () => void;
};

export function useRestaurantOpeningHours(restaurantId: string | undefined): OpeningHoursState {
	const { callBackend } = useAPICall();
	const { logFrontendEvent } = useLogger();
	const { data, error, isStale, reload } = useLoad(restaurantId ?? null, (signal) =>
		callBackend<Record<string, never>, GetRestaurantOpeningHoursResponse>(
			`v1/restaurants/${restaurantId}/opening-hours`,
			{ method: "GET", requestPayload: {}, signal },
		),
	);
	useEffect(() => {
		if (error === null) return;
		logFrontendEvent({
			event_name: "restaurant_opening_hours_fetch_error",
			error_level: "warn",
			payload: { restaurant_id: restaurantId, error: toErrorLogMessage(error) },
		});
	}, [error, logFrontendEvent, restaurantId]);

	return { hours: isStale ? null : data, hasFailed: error !== null && !isNotFound(error), reload };
}
