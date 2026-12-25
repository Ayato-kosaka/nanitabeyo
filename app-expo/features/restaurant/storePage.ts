import type { PublicCoupon } from "@shared/contracts/coupons";
import type { PublicMenus, PublicNews, PublicPhoto } from "@shared/contracts/menus";

/**
 * #2235 店舗が自分で登録した内容。
 *
 * 【設計】店舗詳細の基本形は «店舗のカード 1 枚 + みんなの投稿»。登録がある店舗にだけ、
 * クーポン券・「店舗情報」の行・下端の「予約する」が加わり、投稿と登録した料理を 1 つにまとめた「この店舗の料理」が並ぶ。
 * ネット予約を受け付けていない店舗では、「予約する」の代わりに「電話で予約する」の行と理由を表示する。
 * 店舗側の機能を使っていない店舗では null を渡し、基本形のまま表示する。
 */
export type StorePage = {
	/** 予約を受け付けている店舗だけ。特典から進む場合は、その ID を渡す */
	onReserve: ((couponId?: string) => void) | null;
	/** ネット予約を受け付けていない理由。一時的な停止（paused）か、受付なし（off）。受付中・不明の場合は null */
	closedReason: "paused" | "off" | null;
	/** 1 件目をカードに表示する。並びは `sortCoupons` */
	coupons: readonly PublicCoupon[];
	/** 店舗の現地の日付（YYYY-MM-DD） */
	today: string;
	/** 店舗のタイムゾーン。予約の受付から分かる場合だけ */
	timeZone: string | null;
	menus: PublicMenus | null;
	news: readonly PublicNews[];
	/** 外観・内観など。料理の写真はメニューの品目が持つ */
	photos: readonly PublicPhoto[];
	onOpenPhoto: (index: number) => void;
	/** メニューの取得が終わったか。投稿だけを先に並べると、後から登録した料理が割り込む */
	isSettled: boolean;
};
