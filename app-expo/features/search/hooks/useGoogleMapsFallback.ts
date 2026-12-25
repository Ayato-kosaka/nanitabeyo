import { useCallback } from "react";
import { useDialog } from "@/contexts/DialogProvider";
import { useMapsEmbedModal } from "@/features/maps/hooks/useMapsEmbedModal";
import { useLogger } from "@/hooks/useLogger";
import i18n from "@/lib/i18n";
import { buildGoogleMapsSearchUrl } from "@/lib/googleMaps";

/**
 * #843 【設計】表示できる店舗が無かった «理由»。**型で必須にしてある。**
 *
 * - `empty`        … 条件に合う店舗が 0 件だった
 * - `offline`      … 端末がインターネットに接続されておらず、探せなかった（#2234）
 * - `fetch_failed` … サーバーの失敗で、探せなかった（検索の上限 429 と、時間内に応答が無い場合を含む）
 *
 * ⚠️ **省略可能にしてはいけない。** 本番 30 日の実測で、このダイアログ 5,627 件のうち
 * 3,021 件（53.7%）は «同じユーザーが直前に bulk-import で 429 を受けている» ものだった。
 * 日ごとに見ると 09-11 以降は **ほぼ 100%** これである（09-26 は 87/87、09-25 は 107/107、
 * 09-20 は 202/202。一方 09-09 以前は 0 件）。つまりこの 1 つのイベントが
 * «この条件では店が無い»（= #843 が埋めるべき coverage）と
 * «我々の Google の枠が切れた»（= #1781 で «上げない» と決着済み）を混ぜており、
 * **#843 の進捗を測る当の指標が読めなくなっていた。**
 *
 * 必須にしてあるので、新しい呼び出し口は理由を決めないと typecheck が通らない。
 */
export type GoogleMapsFallbackReason = "empty" | "offline" | "fetch_failed";

/**
 * #843 【設計】ストアの `errorByKey` と `isOfflineByKey` から理由を決める **唯一の場所**。
 *
 * `handleAsyncAction`（`useDishMediaEntriesStore`）は失敗を `.catch` で立て、**その後に** `.finally` で
 * `isLoading` を false にする。したがって «0 件かつ非ロード中» の時点で読めば取り違えない。
 */
export const googleMapsFallbackReasonFor = (
	error: string | null | undefined,
	isOffline: boolean,
): GoogleMapsFallbackReason => {
	if (!error) return "empty";
	return isOffline ? "offline" : "fetch_failed";
};

type GoogleMapsFallbackArgs = {
	reason: GoogleMapsFallbackReason;
	entriesKey?: string;
	/** 画面に表示する料理名。地図の検索語にもする */
	category: string;
	/** 決まっていない場合は、Google マップの操作を出さない */
	location: { latitude: number; longitude: number } | null;
	locale: string;
	/** 同じ条件で取得し直す */
	onRetry: () => void;
	onChooseOther?: () => void;
};

/**
 * 店舗を探した結果、表示できる店舗が無いときのダイアログ。
 *
 * #2234 【設計】理由ごとに、案内と操作を分ける。0 件で取得し直しても結果は変わらず、取得の失敗を
 * 「店舗が無い」と案内すると、ほかの料理を選び直しても同じ失敗を繰り返す。
 *
 * | 理由 | 主の操作 | もう 1 つの操作 |
 * | --- | --- | --- |
 * | 0 件 | ほかの料理を選ぶ | Google マップで開く |
 * | 通信の切断 | 再試行 | 閉じる（地図も開けないため） |
 * | サーバーの失敗 | 再試行 | Google マップで開く |
 *
 * #843 【設計】Google マップは、アプリ内の地図（`useMapsEmbedModal`、mode=search）で開く。
 * 外部のアプリやブラウザで開くのは、埋め込みの地図を使えない場合だけ。
 */
export function useGoogleMapsFallback({ source }: { source: string }) {
	const { showDialog } = useDialog();
	const { showMapsEmbedModal } = useMapsEmbedModal();
	const { logFrontendEvent } = useLogger();

	const showGoogleMapsFallbackDialog = useCallback(
		({ reason, entriesKey, category, location, locale, onRetry, onChooseOther }: GoogleMapsFallbackArgs) => {
			// ⚠️ 既存の `reason` は dismissed 側が «閉じ方» に使っている名前なので、
			// 原因はどのイベントでも `fallbackReason` で揃える（片方だけ改名しない）
			const payload = { fallbackReason: reason, entriesKey, category, source };
			const at = { latitude: location?.latitude, longitude: location?.longitude };

			logFrontendEvent({
				event_name: "google_maps_fallback_dialog_shown",
				// ⚠️ **`fetch_failed` でも `error` へ上げないこと。** ほぼ全件が検索の日次上限で、失敗そのものは
				// `api_call_error` に残る。上げると夜間の Error Triage が毎晩 «障害規模» になり、
				// 本物の障害が埋もれる（#1946）。
				error_level: "warn",
				payload: { ...payload, ...at },
			});

			const openMap = () => {
				if (!location) return;
				const hl = locale.split("-")[0];
				logFrontendEvent({
					event_name: "google_maps_fallback_opened",
					error_level: "log",
					payload: { ...payload, ...at },
				});
				showMapsEmbedModal({
					mode: "search",
					q: category,
					center: location,
					hl,
					title: category,
					externalUrl: buildGoogleMapsSearchUrl(category, location, { hl }),
					source,
				});
			};
			const hasMap = location !== null && reason !== "offline";
			const isEmpty = reason === "empty";
			const message = {
				empty: "Search.googleMapsFallback.empty",
				offline: "Booking.errorOffline",
				fetch_failed: "Booking.errorServer",
			}[reason];

			showDialog(i18n.t(message, { dish: category }), {
				okLabel: i18n.t(isEmpty ? "Search.googleMapsFallback.chooseOther" : "Common.retry"),
				cancelLabel: i18n.t(hasMap ? "Search.googleMapsFallback.confirm" : "Search.googleMapsFallback.cancel"),
				onConfirm: () => (isEmpty ? onChooseOther?.() : onRetry()),
				onCancel: hasMap ? openMap : undefined,
				onHide: (closedBy) => {
					// 再試行と地図は «閉じた» ではないため、記録しない
					if (closedBy === "confirm" ? !isEmpty : closedBy === "cancel" && hasMap) return;
					logFrontendEvent({
						event_name: "google_maps_fallback_dismissed",
						error_level: "log",
						// ⚠️ この `reason` は «閉じ方» で、以前からある名前。過去のクエリが読んでいるので意味を変えない
						payload: { ...payload, reason: closedBy },
					});
				},
			});
		},
		[logFrontendEvent, showDialog, showMapsEmbedModal, source],
	);

	return { showGoogleMapsFallbackDialog };
}
