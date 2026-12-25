import type { GetRestaurantProfileResponse } from "@shared/api/v1/res";
import { useRouter } from "expo-router";
import React, { useCallback, useMemo, useRef } from "react";
import { StyleSheet, Text } from "react-native";
import type { Palette } from "@/constants/Palette";
import { useThemedStyles } from "@/contexts/ThemeProvider";
import { StoreAvailability, type ReserveChoice } from "@/features/booking/components/StoreAvailability";
import { useBookingApi } from "@/features/booking/hooks/useBookingApi";
import { useLoad } from "@/features/booking/hooks/useLoad";
import { useBookingFormat } from "@/features/booking/lib/format";
import { CouponSection, MenuSection, NewsSection, VideoSection } from "@/features/restaurant/components/StoreSections";
import { useStorePage } from "@/features/restaurant/hooks/useStorePage";
import type { RestaurantDetailSlots } from "@/features/restaurant/slots";
import { useHaptics } from "@/hooks/useHaptics";
import { useLocale } from "@/hooks/useLocale";
import { useLogger } from "@/hooks/useLogger";
import i18n from "@/lib/i18n";

const NO_SLOTS: RestaurantDetailSlots = {};

/**
 * #2194 店のページの追加区画に、店が自分で出しているものを詰める。
 *
 * 【設計】店が使い始めていない店（全体のほとんど）では、ここは 1 つも問い合わせず空を返す。
 * 見た目も速さも、追加区画が無いのと同じになる。
 */
export function useStoreSlots(
	restaurantId: string,
	profile: GetRestaurantProfileResponse | null,
	/** どの投稿を見て来たか。予約へ引き継ぐ */
	fromPostId: string | null = null,
) {
	const styles = useThemedStyles(createStyles);
	const router = useRouter();
	const { locale } = useLocale();
	const { lightImpact } = useHaptics();
	const { logFrontendEvent } = useLogger();
	const format = useBookingFormat();
	const bookingApi = useBookingApi();
	const managedId = profile?.isManagedByStore === true ? restaurantId : null;

	const booking = useLoad(managedId, (signal) => bookingApi.summary(managedId!, { partySize: 2 }, signal));
	const store = booking.data && booking.data.state !== "off" ? booking.data : null;
	const page = useStorePage(managedId);

	const picked = useRef<ReserveChoice>({});
	const setPicked = useCallback((choice: ReserveChoice) => {
		picked.current = choice;
	}, []);

	const slots = useMemo((): RestaurantDetailSlots => {
		if (!managedId) return NO_SLOTS;
		const params = { locale, restaurantId: managedId };
		const log = (action: string) =>
			logFrontendEvent({
				event_name: "restaurant_detail_action",
				error_level: "log",
				payload: { restaurant_id: managedId, action },
			});
		const reserve = ({ date, minute, partySize }: ReserveChoice, from: "button" | "time") => {
			lightImpact();
			log(from === "time" ? "reserve_time" : "reserve");
			router.push({
				pathname: "/[locale]/restaurant/[restaurantId]/reserve",
				params: {
					...params,
					date,
					time: minute?.toString(),
					party: partySize?.toString(),
					pick: minute === undefined ? undefined : "1",
					post: fromPostId ?? undefined,
				},
			});
		};
		const openPhotos = (index: number) => {
			lightImpact();
			log("photos");
			router.push({
				pathname: "/[locale]/restaurant/[restaurantId]/photos",
				params: { ...params, initialIndex: String(index) },
			});
		};
		const photos = page.photos ? [page.photos.cover, ...page.photos.photos].filter((photo) => photo !== null) : [];
		const isOpen = store?.state === "open";
		return {
			reservation: isOpen
				? { label: i18n.t("Booking.bookTitle"), onPress: () => reserve(picked.current, "button") }
				: null,
			availability: isOpen ? (
				<StoreAvailability
					api={bookingApi}
					store={store}
					onPick={setPicked}
					onReserve={(choice) => reserve(choice, "time")}
				/>
			) : store ? (
				<Text style={styles.paused}>
					{store.pausedUntilMs === null
						? i18n.t("Booking.pausedTitle")
						: i18n.t("Booking.pausedShort", { time: format.moment(store.pausedUntilMs, store.timeZone) })}
				</Text>
			) : null,
			photos: photos.map(({ id, image }, index) => ({
				id,
				imageUrl: image.mediumUrl,
				isVideo: false,
				onPress: () => openPhotos(index),
			})),
			news: page.news ? <NewsSection news={page.news} /> : null,
			coupons: isOpen && page.coupons ? <CouponSection coupons={page.coupons} /> : null,
			menu: page.menus ? (
				<MenuSection
					menus={page.menus}
					onOpen={() => {
						lightImpact();
						log("menu");
						router.push({ pathname: "/[locale]/restaurant/[restaurantId]/menu", params });
					}}
				/>
			) : null,
			videos: page.videos ? (
				<VideoSection
					videos={page.videos}
					onOpen={(index) => {
						lightImpact();
						log("store_video");
						router.push({
							pathname: "/[locale]/restaurant/[restaurantId]/videos",
							params: { ...params, initialIndex: String(index) },
						});
					}}
				/>
			) : null,
		};
	}, [
		managedId,
		locale,
		fromPostId,
		store,
		page.photos,
		page.news,
		page.menus,
		page.videos,
		page.coupons,
		bookingApi,
		format,
		lightImpact,
		logFrontendEvent,
		router,
		setPicked,
		styles.paused,
	]);
	return { slots, isSettled: managedId === null || !booking.isLoading };
}

const createStyles = (c: Palette) =>
	StyleSheet.create({
		paused: { paddingTop: 4, fontSize: 14, lineHeight: 21, color: c.textSecondaryStrong },
	});
