import type { PublicCouponList } from "@shared/contracts/coupons";
import type { PublicMenus, PublicNews, PublicPhotos } from "@shared/contracts/menus";
import { useRouter } from "expo-router";
import { useMemo } from "react";
import { useBookingApi } from "@/features/booking/hooks/useBookingApi";
import { useLoad } from "@/features/booking/hooks/useLoad";
import { sortCoupons } from "@/features/booking/lib/coupon";
import { useBookingFormat } from "@/features/booking/lib/format";
import { isNotFound } from "@/features/booking/lib/problem";
import type { RestaurantProfileState } from "@/features/restaurant/hooks/useRestaurantProfile";
import type { StorePage } from "@/features/restaurant/storePage";
import { useAPICall } from "@/hooks/useAPICall";
import { useHaptics } from "@/hooks/useHaptics";
import { useLocale } from "@/hooks/useLocale";
import { useLogger } from "@/hooks/useLogger";

/** 店舗が登録した内容（メニュー・写真・お知らせ・クーポン）を API から読む */
export function useStorePageApi() {
	const { callBackend } = useAPICall();
	const { locale } = useLocale();
	return useMemo(() => {
		const lang = locale.split("-")[0];
		const get = <R>(id: string, part: string, signal?: AbortSignal) =>
			callBackend<Record<string, unknown>, R>(`v1/restaurants/${encodeURIComponent(id)}/${part}`, {
				method: "GET",
				requestPayload: { lang },
				signal,
				// アプリが API より先に配られている間は 404 になる
				expectedStatuses: [404],
			});
		return {
			menus: (id: string, signal?: AbortSignal) => get<PublicMenus>(id, "menus", signal),
			photos: async (id: string, signal?: AbortSignal) => {
				const { cover, photos } = await get<PublicPhotos>(id, "photos", signal);
				return cover ? [cover, ...photos] : photos;
			},
			news: (id: string, signal?: AbortSignal) => get<PublicNews[]>(id, "news", signal),
			coupons: async (id: string, signal?: AbortSignal) => (await get<PublicCouponList>(id, "coupons", signal)).items,
		};
	}, [callBackend, locale]);
}

const NONE: readonly never[] = [];
/** 受付の状況を取得できず、店舗のタイムゾーンが分からない場合に使う */
const DEFAULT_ZONE = "Asia/Tokyo";

/**
 * 店舗詳細に加える内容。
 *
 * 【設計】店舗側の機能を使っていない店舗（大半の店舗）では 1 件も問い合わせず、null を返す。
 * いずれかを取得できなくても、その部分が表示されないだけで、店舗詳細は成り立つ。
 */
export function useStorePage(
	restaurantId: string,
	{ profile, isSettled }: RestaurantProfileState,
	/** どの投稿を見て来たか。予約へ引き継ぐ */
	fromPostId: string | null = null,
): StorePage | null {
	const router = useRouter();
	const { locale } = useLocale();
	const { lightImpact } = useHaptics();
	const { logFrontendEvent } = useLogger();
	const api = useStorePageApi();
	const bookingApi = useBookingApi();
	// 閉店した店舗では、予約もメニューも表示しない
	const id = profile?.isManagedByStore === true && !profile.isClosed ? restaurantId : null;

	const booking = useLoad(id, (signal) => bookingApi.summary(id!, { partySize: 2 }, signal));
	const menus = useLoad(id, (signal) => api.menus(id!, signal));
	const photos = useLoad(id, (signal) => api.photos(id!, signal));
	const news = useLoad(id, (signal) => api.news(id!, signal));
	const coupons = useLoad(id, (signal) => api.coupons(id!, signal));
	const format = useBookingFormat();
	const reception = booking.data?.state === "open" || booking.data?.state === "paused" ? booking.data : null;
	const timeZone = reception?.timeZone ?? null;
	// 受付の状況を取得できない間も「予約する」を残す。受け付けていない場合は、次の画面で案内する
	const canReserve = booking.data
		? booking.data.state === "open"
		: booking.error !== null && !isNotFound(booking.error);
	const closedReason = booking.data && booking.data.state !== "open" ? booking.data.state : null;
	const sortedCoupons = useMemo(
		() => (coupons.data ? sortCoupons(coupons.data, format.split(Date.now(), timeZone ?? DEFAULT_ZONE).date) : NONE),
		[coupons.data, format, timeZone],
	);
	const isMenuSettled = isSettled && !menus.isLoading;

	return useMemo((): StorePage | null => {
		if (!id) return null;
		const params = { locale, restaurantId: id };
		const log = (action: string) => {
			lightImpact();
			logFrontendEvent({
				event_name: "restaurant_detail_action",
				error_level: "log",
				payload: { restaurant_id: id, action },
			});
		};
		return {
			onReserve: canReserve
				? (couponId) => {
						log("reserve");
						router.push({
							pathname: "/[locale]/restaurant/[restaurantId]/reserve",
							params: { ...params, post: fromPostId ?? undefined, coupon: couponId },
						});
					}
				: null,
			closedReason,
			// クーポンは予約の手続きで選ぶ。予約を受け付けていない間は表示しない
			coupons: canReserve ? sortedCoupons : NONE,
			timeZone,
			menus: menus.data,
			news: news.data ?? NONE,
			photos: photos.data ?? NONE,
			onOpenPhoto: (index) => {
				log("photos");
				router.push({
					pathname: "/[locale]/restaurant/[restaurantId]/photos",
					params: { ...params, initialIndex: String(index) },
				});
			},
			isSettled: isMenuSettled,
		};
	}, [
		id,
		locale,
		fromPostId,
		canReserve,
		closedReason,
		timeZone,
		sortedCoupons,
		isMenuSettled,
		menus.data,
		photos.data,
		news.data,
		lightImpact,
		logFrontendEvent,
		router,
	]);
}
