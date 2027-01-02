/**
 * 料理の一覧の表示位置。登録・編集の画面から戻ったときに、絞り込みとスクロールの位置を元に戻す。
 * 画面を開いている間だけ保持する（次に開いたときは、先頭から表示する）。
 */
type Place = { storeId: string; search: string; top: number };
let place: Place | null = null;
/** 登録・編集の画面で保存した料理。一覧に戻ったときに、その行を示す */
let saved: { storeId: string; itemId: string } | null = null;

/** スクロールするのは画面の枠（StoreShell の main） */
const scroller = () => document.getElementById("main");

export const keepListPlace = (storeId: string, search: string) => {
	place = { storeId, search, top: scroller()?.scrollTop ?? 0 };
};
/** 一覧へ戻るときの検索条件 */
export const listSearch = (storeId: string) => (place?.storeId === storeId ? place.search : "");
export const keepSavedItem = (storeId: string, itemId: string) => {
	saved = { storeId, itemId };
};
/** 一覧を表示した後に 1 回だけ呼ぶ。直前に保存した料理の ID を返す */
export function restoreListPlace(storeId: string, search: string): string | null {
	if (place?.storeId === storeId && place.search === search) scroller()?.scrollTo({ top: place.top });
	const itemId = saved?.storeId === storeId ? saved.itemId : null;
	place = null;
	saved = null;
	return itemId;
}
/** 料理の行が画面に入っていない場合に、その行まで移動する。絞り込みの条件に一致せず、行が無い場合は何もしない */
export function showRow(itemId: string) {
	const row = document.querySelector(`[data-item="${itemId}"]`);
	const frame = scroller()?.getBoundingClientRect();
	if (!row || !frame) return;
	const { top, bottom } = row.getBoundingClientRect();
	if (top < frame.top || bottom > frame.bottom) row.scrollIntoView({ block: "center" });
}
