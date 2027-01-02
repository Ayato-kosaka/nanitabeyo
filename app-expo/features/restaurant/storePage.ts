import type { PublicCoupon } from "@shared/contracts/coupons";
import type { PublicNews, PublicPhoto } from "@shared/contracts/menus";

/**
 * 店舗詳細に表示する、店舗が登録した内容と予約の状況。店舗側の機能を使っていない店舗では EMPTY のままになる。
 */
export type StorePage = {
	/** 予約を受け付けている */
	canReserve: boolean;
	/** 最初に空いている日と人数。「予約する」は、この日と人数で始める */
	firstOpen: { date: string; partySize: number } | null;
	/** ネット予約を受け付けていない理由。受付中・不明・店舗側の機能を使っていない場合は null */
	closedReason: string | null;
	/** 1 件目を券の形で表示する */
	coupons: readonly PublicCoupon[];
	/** 店舗の現地の日付（YYYY-MM-DD） */
	today: string;
	/** 店舗のタイムゾーン。予約の受付から分かる場合だけ */
	timeZone: string | null;
	news: readonly PublicNews[];
	/** 外観・内観など */
	photos: readonly PublicPhoto[];
};
export const EMPTY_STORE_PAGE: StorePage = {
	canReserve: false,
	firstOpen: null,
	closedReason: null,
	coupons: [],
	today: "",
	timeZone: null,
	news: [],
	photos: [],
};
