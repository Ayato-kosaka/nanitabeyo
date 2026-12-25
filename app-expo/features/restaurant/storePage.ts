import type { PublicCoupon } from "@shared/contracts/coupons";
import type { PublicMenus, PublicNews, PublicPhoto } from "@shared/contracts/menus";

/**
 * #2235 店舗が自分で登録した内容。
 *
 * 【設計】店舗詳細の基本形は «店舗のカード 1 枚 + みんなの投稿»。登録がある店舗にだけ、
 * 特典の行・「店舗情報」の行・「メニュー」のタブ・下端の「予約する」が加わる。
 * 店舗側の機能を使っていない店舗では null を渡し、基本形のまま表示する。
 */
export type StorePage = {
	/** 予約を受け付けている店舗だけ */
	onReserve: (() => void) | null;
	coupons: readonly PublicCoupon[];
	menus: PublicMenus | null;
	news: readonly PublicNews[];
	/** 外観・内観など。料理の写真はメニューの品目が持つ */
	photos: readonly PublicPhoto[];
	onOpenPhoto: (index: number) => void;
	/** メニューの取得が終わったか。投稿が無い店舗で、メニューを先に開くかの判断に使う */
	isSettled: boolean;
};
