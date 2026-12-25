import { readBookingLink } from "@shared/domain/guestBooking";
import { router, useLocalSearchParams } from "expo-router";
import React, { useState } from "react";
import {
	BookingClosed,
	BookingFailure,
	BookingLoading,
	BookingMissing,
} from "@/features/booking/components/BookingStates";
import { ReserveFlow } from "@/features/booking/components/ReserveFlow";
import { useBookingApi } from "@/features/booking/hooks/useBookingApi";
import { useLeave } from "@/features/booking/hooks/useLeave";
import { useLoad } from "@/features/booking/hooks/useLoad";
import { isNotFound } from "@/features/booking/lib/problem";
import { useAndroidHardwareBack } from "@/hooks/useAndroidHardwareBack";
import { useLocale } from "@/hooks/useLocale";
import i18n from "@/lib/i18n";

/**
 * #2194 アプリの中の予約。
 *
 * 店のページの «予約する» と空き時刻から入る（`?date=&time=&party=`。ブラウザの予約ページと同じ名前）。
 * `coupon` は、店舗詳細で「このクーポンで予約する」を押した特典。
 * `pick=1` は 時刻を押して来たことを表す。その時刻をすぐ押さえて、次の画面から始める。
 * 中身は features/booking。ここは店の情報を取り、前後の画面へつなぐだけ。
 */
export default function ReserveScreen() {
	const { restaurantId: storeKey, ...params } = useLocalSearchParams<Record<string, string>>() as {
		restaurantId: string;
	} & Record<string, string>;
	const { locale } = useLocale();
	const api = useBookingApi();
	// 開いたときの条件だけを使う。画面を進めても読み直さない
	const [link] = useState(() => readBookingLink(new URLSearchParams(params).toString()));
	const [fromCouponId] = useState(params.coupon ?? null);
	const { data: page, error, reload } = useLoad(storeKey, (signal) => api.page(storeKey, signal));
	const leave = useLeave({
		pathname: "/[locale]/restaurant/[restaurantId]",
		params: { locale, restaurantId: page?.restaurantId ?? storeKey },
	});
	const isOpen = page?.state === "open";
	// 流れの途中の «戻る» は ReserveFlow が受け持つ
	useAndroidHardwareBack(isOpen ? undefined : leave);

	const frame = { title: i18n.t("Booking.bookTitle"), onBack: leave, testID: "reserve-screen" };
	if (error && !page) {
		return isNotFound(error) ? (
			<BookingMissing {...frame} message={i18n.t("Booking.storeNotFoundTitle")} />
		) : (
			<BookingFailure {...frame} error={error} onRetry={reload} />
		);
	}
	if (!page) return <BookingLoading {...frame} />;
	if (!isOpen) return <BookingClosed {...frame} api={api} page={page} />;
	return (
		<ReserveFlow
			api={api}
			page={page}
			link={link}
			fromCouponId={fromCouponId}
			isTimePicked={params.pick === "1"}
			onLeave={leave}
			// 予約が済んだら、この画面へは戻さない（戻ると、もう一度予約する画面が出る）
			onBooked={({ id }) =>
				router.replace({ pathname: "/[locale]/bookings/[bookingId]", params: { locale, bookingId: id, isNew: "1" } })
			}
			onWaiting={() => router.replace({ pathname: "/[locale]/bookings", params: { locale, waiting: "1" } })}
			onOtherStore={(store, date, partySize) =>
				router.push({
					pathname: "/[locale]/restaurant/[restaurantId]/reserve",
					params: {
						locale,
						restaurantId: store.key,
						date,
						time: String(store.minute),
						pick: "1",
						party: String(partySize),
						from: page.storeId,
					},
				})
			}
		/>
	);
}
