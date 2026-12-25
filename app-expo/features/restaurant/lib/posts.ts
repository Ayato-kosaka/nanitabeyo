import { selectEntryByMediaId, useDishMediaEntriesStore } from "@/stores/useDishMediaEntriesStore";

/**
 * 利用者の投稿だけを、元の順で返す。格子と、押した先の全画面の表示で同じ並び（同じ位置）になるように、どちらもこれを使う。
 *
 * #2235 【設計】店舗の投稿の一覧（API）には、店舗がメニューに登録した写真も混ざる。利用者の投稿と区別できず、
 * 登録した料理のカードにも同じ写真があるため、並べない。店舗の公式動画は該当せず、投稿として並ぶ。
 *
 * @param dishId 指定した料理（`dishes.id`）の投稿だけにする
 */
export function guestPosts(dishMediaIds: string[], dishId?: string): string[] {
	const state = useDishMediaEntriesStore.getState();
	return dishMediaIds.filter((id) => {
		const entry = selectEntryByMediaId(id)(state);
		return !entry?.dish_media.isStorePhoto && (dishId === undefined || entry?.dish.id === dishId);
	});
}
