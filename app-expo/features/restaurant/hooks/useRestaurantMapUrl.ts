import { useEffect, useState } from "react";
import { useAPICall } from "@/hooks/useAPICall";
import { useLocale } from "@/hooks/useLocale";
import { useLogger } from "@/hooks/useLogger";
import { buildMapsEmbedTokenRequestPayload, buildMapsEmbedUrlFromToken } from "@/features/maps/embedUrl";
import type { CreateMapsEmbedTokenDto } from "@shared/api/v1/dto";
import type { CreateMapsEmbedTokenResponse } from "@shared/api/v1/res";

/** 店の 1 区画と、最寄りの大通りが入る広さ */
const MAP_ZOOM = 16;

/**
 * #2194 店のページに置く地図の URL。`undefined` は読み込み中、`null` は出せない。
 *
 * 使うのは無料の埋め込み地図だけで、Google Places の枠は使わない。
 * 鍵が無い環境では発行が 503 になるので、そのときは地図の欄ごと出さない
 * （経路と «Google マップで開く» は残る）。
 */
export function useRestaurantMapUrl(googlePlaceId: string | undefined): string | null | undefined {
	const { callBackend } = useAPICall();
	const { logFrontendEvent } = useLogger();
	const { locale } = useLocale();
	const [url, setUrl] = useState<string | null | undefined>(undefined);

	useEffect(() => {
		if (!googlePlaceId) return;
		let isCurrent = true;
		setUrl(undefined);

		callBackend<CreateMapsEmbedTokenDto, CreateMapsEmbedTokenResponse>("v1/maps/embed-token", {
			method: "POST",
			requestPayload: buildMapsEmbedTokenRequestPayload({
				mode: "place",
				q: `place_id:${googlePlaceId}`,
				zoom: MAP_ZOOM,
				hl: locale.split("-")[0],
			}),
			// 鍵の無い環境では、店を開くたびに必ず返る。障害として数えない
			expectedStatuses: [503],
		})
			.then(({ token }) => {
				if (isCurrent) setUrl(buildMapsEmbedUrlFromToken(token));
			})
			.catch((error) => {
				if (!isCurrent) return;
				setUrl(null);
				logFrontendEvent({
					event_name: "restaurant_map_fetch_error",
					error_level: "warn",
					payload: { google_place_id: googlePlaceId, error: error instanceof Error ? error.message : "Unknown" },
				});
			});

		return () => {
			isCurrent = false;
		};
	}, [callBackend, googlePlaceId, locale, logFrontendEvent]);

	return url;
}
