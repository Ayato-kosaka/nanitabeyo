import { selectEntryByMediaId, useDishMediaEntriesStore } from "@/stores/useDishMediaEntriesStore";

/**
 * 店舗がメニューに登録した写真か。
 *
 * #2235 【設計】店舗の投稿の一覧（API）には、この写真も混ざる。「みんなの投稿」には並べない。
 * 利用者の投稿と区別できず、同じ写真が「メニュー」にもあるため。店舗の公式動画は該当せず、これまでどおり並ぶ。
 */
export const isStorePhoto = (dishMediaId: string): boolean =>
	selectEntryByMediaId(dishMediaId)(useDishMediaEntriesStore.getState())?.dish_media.isStorePhoto === true;

/** 「みんなの投稿」に並べる投稿。格子と、押した先の全画面の表示で同じ並び（同じ位置）になるように、どちらもこれを使う */
export const guestPosts = (dishMediaIds: string[]): string[] => dishMediaIds.filter((id) => !isStorePhoto(id));
