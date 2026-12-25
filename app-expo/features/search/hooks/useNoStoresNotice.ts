import { useCallback, useEffect, useRef } from "react";
import { shallow } from "zustand/shallow";
import { dishSearchOf, retryDishSearch } from "@/features/dishMedia/lib/dishSearch";
import { googleMapsFallbackReasonFor, useGoogleMapsFallback } from "@/features/search/hooks/useGoogleMapsFallback";
import { useLocale } from "@/hooks/useLocale";
import {
	type DishMediaEntriesStore,
	selectIdsByKey,
	useDishMediaEntriesStore,
} from "@/stores/useDishMediaEntriesStore";

/**
 * #828 【設計】店舗を探した結果を表示する画面で、表示できる店舗が無いときに、理由を示して前の画面へ戻す。
 *
 * 先に画面を閉じるのは、iOS でダイアログの描画先が transparentModal より下にあり、開いたままでは隠れるため。
 * そのため「再試行」は、取得をやり直したうえで画面を開き直す。
 */
export function useNoStoresNotice({
	entriesKey,
	source,
	leave,
	reopen,
	chooseOther,
}: {
	entriesKey: string | undefined;
	source: string;
	leave: () => void;
	reopen: () => void;
	/** 「ほかの料理を選ぶ」。戻った画面で選べる場合は省く */
	chooseOther?: () => void;
}): void {
	const { locale } = useLocale();
	const { showGoogleMapsFallbackDialog } = useGoogleMapsFallback({ source });
	const selector = useCallback(
		(state: DishMediaEntriesStore) => selectIdsByKey(entriesKey ?? "", "dish_media")(state),
		[entriesKey],
	);
	const { ids, isLoading, error, isOffline } = useDishMediaEntriesStore(selector, shallow);
	const hasNoStores = !isLoading && ids.length === 0;
	const noticedKey = useRef<string | null>(null);

	useEffect(() => {
		if (!entriesKey || !hasNoStores || noticedKey.current === entriesKey) return;
		noticedKey.current = entriesKey;

		// 探していない場合（結果の画面の再読み込みなど）は、店舗が無いとは言えないため、戻すだけにする
		const search = dishSearchOf(entriesKey);
		if (search) {
			showGoogleMapsFallbackDialog({
				reason: googleMapsFallbackReasonFor(error, isOffline),
				entriesKey,
				category: search.dishName,
				location: search.location,
				locale,
				onRetry: () => {
					retryDishSearch(entriesKey);
					reopen();
				},
				onChooseOther: chooseOther,
			});
		}
		leave();
	}, [chooseOther, entriesKey, error, hasNoStores, isOffline, leave, locale, reopen, showGoogleMapsFallbackDialog]);
}
