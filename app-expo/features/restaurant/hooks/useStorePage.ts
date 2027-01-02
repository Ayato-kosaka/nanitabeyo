import type { PublicCouponList } from "@shared/contracts/coupons";
import type { PublicNews, PublicPhotos } from "@shared/contracts/menus";
import { useEffect, useMemo, useState } from "react";
import { useBookingApi } from "@/features/booking/hooks/useBookingApi";
import { type Loaded, useLoad } from "@/features/booking/hooks/useLoad";
import { sortCoupons } from "@/features/booking/lib/coupon";
import { useBookingFormat } from "@/features/booking/lib/format";
import { isNotFound } from "@/features/booking/lib/problem";
import type { RestaurantProfileState } from "@/features/restaurant/hooks/useRestaurantProfile";
import { EMPTY_STORE_PAGE, type StorePage } from "@/features/restaurant/storePage";
import { useAPICall } from "@/hooks/useAPICall";
import { useLocale } from "@/hooks/useLocale";
import i18n from "@/lib/i18n";

/** 店舗が登録した内容（写真・お知らせ・クーポン）を API から読む */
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
			photos: (id: string, signal?: AbortSignal) => get<PublicPhotos>(id, "photos", signal),
			news: (id: string, signal?: AbortSignal) => get<PublicNews[]>(id, "news", signal),
			coupons: async (id: string, signal?: AbortSignal) => (await get<PublicCouponList>(id, "coupons", signal)).items,
		};
	}, [callBackend, locale]);
}

/** 受付の状況を取得できず、店舗のタイムゾーンが分からない場合に使う */
const DEFAULT_ZONE = "Asia/Tokyo";
/** 配置が決まるまで待つ上限。過ぎたら、分かっている内容だけで表示する */
const PENDING_MS = 1500;

/**
 * #2404 店舗側の機能を使っていない店舗（大半の店舗）では、1 件も問い合わせない。
 * いずれかを取得できなくても、残りの内容で店舗詳細は成り立つ。取得できなかったことは `hasFailed` で画面に示す。
 */
export function useStorePage(
	restaurantId: string,
	{ profile, isSettled: isProfileSettled, hasFailed: hasProfileFailed, reload: reloadProfile }: RestaurantProfileState,
): {
	page: StorePage;
	/** 主な操作とクーポンの有無がまだ分からない。先に料理を並べると、分かった後に位置がずれて、別の料理を押す */
	isPending: boolean;
	hasFailed: boolean;
	/** 取得できなかったものだけを、もう一度取得する */
	retry: () => void;
} {
	const api = useStorePageApi();
	const bookingApi = useBookingApi();
	const format = useBookingFormat();
	// 閉店した店舗では、予約もクーポンも表示しない
	const id = profile?.isManagedByStore === true && !profile.isClosed ? restaurantId : null;
	const booking = useLoad(id, (signal) => bookingApi.summary(id!, {}, signal));
	const coupons = useLoad(id, (signal) => api.coupons(id!, signal));
	const photos = useLoad(id, (signal) => api.photos(id!, signal));
	const news = useLoad(id, (signal) => api.news(id!, signal));

	const page = useMemo((): StorePage => {
		if (!id) return EMPTY_STORE_PAGE;
		const state = booking.data;
		// 受付の状況を取得できない間も「予約する」を残す。受け付けていない場合は、次の画面で案内する
		const canReserve = state ? state.state === "open" : booking.error !== null && !isNotFound(booking.error);
		const timeZone = state && state.state !== "off" ? state.timeZone : null;
		const { date: today } = format.split(Date.now(), timeZone ?? DEFAULT_ZONE);
		return {
			canReserve,
			firstOpen: state?.state === "open" ? state.next : null,
			closedReason:
				!state || state.state === "open"
					? null
					: state.state === "off"
						? i18n.t("Booking.offTitle")
						: state.pausedUntilMs === null
							? i18n.t("Booking.pausedTitle")
							: i18n.t("Booking.pausedShort", { time: format.moment(state.pausedUntilMs, state.timeZone) }),
			// クーポンは予約の手続きで選ぶ。予約を受け付けていない間は表示しない
			coupons: canReserve && coupons.data ? sortCoupons(coupons.data, today) : [],
			today,
			timeZone,
			news: news.data ?? [],
			photos: photos.data ? [photos.data.cover, ...photos.data.photos].filter((photo) => photo !== null) : [],
		};
	}, [id, booking.data, booking.error, coupons.data, news.data, photos.data, format]);

	const parts = [booking, coupons, photos, news];
	// API が未提供の間（404）は、取得し直しても変わらない
	const isFailed = ({ error }: Loaded<unknown>) => error !== null && !isNotFound(error);
	const retry = () => {
		if (hasProfileFailed) reloadProfile();
		for (const part of parts) if (isFailed(part)) part.reload();
	};

	const isSettled = isProfileSettled && !booking.isLoading && !coupons.isLoading;
	// 一度決まった後は、取得し直している間も表示を残す
	const [isReady, setIsReady] = useState(false);
	useEffect(() => {
		const timer = setTimeout(() => setIsReady(true), isSettled ? 0 : PENDING_MS);
		return () => clearTimeout(timer);
	}, [isSettled]);
	return {
		page,
		isPending: !isSettled && !isReady,
		// 受付の状況だけを取得できない場合は、「予約する」を残して次の画面で案内する
		hasFailed: hasProfileFailed || [coupons, photos, news].some(isFailed),
		retry,
	};
}
