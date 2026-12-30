/**
 * 料理の一覧の表示位置。登録・編集の画面から戻ったときに、絞り込みとスクロールの位置を元に戻す。
 * 画面を開いている間だけ保持する（次に開いたときは、先頭から表示する）。
 */
type Place = { storeId: string; search: string; top: number };
let place: Place | null = null;

/** スクロールするのは画面の枠（StoreShell の main） */
const scroller = () => document.getElementById("main");

export const keepListPlace = (storeId: string, search: string) => {
	place = { storeId, search, top: scroller()?.scrollTop ?? 0 };
};
/** 一覧へ戻るときの検索条件 */
export const listSearch = (storeId: string) => (place?.storeId === storeId ? place.search : "");
/** 一覧を表示した後に 1 回だけ呼ぶ */
export function restoreListPlace(storeId: string, search: string) {
	if (place?.storeId === storeId && place.search === search) scroller()?.scrollTo({ top: place.top });
	place = null;
}
