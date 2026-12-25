import { useDishMediaEntriesStore } from "@/stores/useDishMediaEntriesStore";

/** 料理と場所で店舗を探す取得。結果は `entriesKey` ごとにストアへ入れる */
export type DishSearch = {
	/** 画面に表示する料理名 */
	dishName: string;
	/** 地図で開き直すための場所。サジェストで選んだ直後は、まだ決まっていない */
	location: { latitude: number; longitude: number } | null;
	fetchIds: () => Promise<string[]>;
};

/**
 * #2234 【設計】失敗したときに同じ条件で取得し直せるように、取得の方法を覚えておく。
 * 結果の画面は取得の条件を知らず、URL にも載せていないため、画面からは作り直せない。
 */
const searches = new Map<string, DishSearch>();
export const dishSearchOf = (entriesKey: string): DishSearch | undefined => searches.get(entriesKey);

/** 取得済みと取得中のものは、重ねて取得しない */
export function retryDishSearch(entriesKey: string): void {
	const { mediaIdsByKey, isLoadingByKey, updateMediaIdsByKeyAsync } = useDishMediaEntriesStore.getState();
	const search = searches.get(entriesKey);
	if (!search || mediaIdsByKey[entriesKey] !== undefined || isLoadingByKey[entriesKey]) return;
	void updateMediaIdsByKeyAsync(entriesKey, search.fetchIds(), (_, fetchedIds) => fetchedIds);
}

export function startDishSearch(entriesKey: string, search: DishSearch): void {
	searches.set(entriesKey, search);
	retryDishSearch(entriesKey);
}
