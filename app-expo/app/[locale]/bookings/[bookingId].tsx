import { router, useFocusEffect, useLocalSearchParams } from "expo-router";
import React, { useCallback, useEffect, useRef } from "react";
import { AppState } from "react-native";
import { useAuth } from "@/contexts/AuthProvider";
import { BookingDetail } from "@/features/booking/components/BookingDetail";
import { BookingFailure, BookingLoading, BookingMissing } from "@/features/booking/components/BookingStates";
import { useBookingApi } from "@/features/booking/hooks/useBookingApi";
import { useLeave } from "@/features/booking/hooks/useLeave";
import { useLoad } from "@/features/booking/hooks/useLoad";
import { useMyBookings } from "@/features/booking/hooks/useMyBookings";
import { readReply } from "@/features/booking/lib/noticeLink";
import { isNotFound } from "@/features/booking/lib/problem";
import { useBookingsStore } from "@/features/booking/stores/useBookingsStore";
import { useAndroidHardwareBack } from "@/hooks/useAndroidHardwareBack";
import { useLocale } from "@/hooks/useLocale";
import i18n from "@/lib/i18n";

const HOLD_RELOAD_MS = 8_000;

/**
 * #2194 予約 1 件の確認・変更・取消。
 *
 * 【設計】URL に出すのは予約の ID だけ。予約を開く鍵は一覧（`/v1/booking/mine`）か端末の控えから引く。
 * 鍵を URL に載せると、画面の名前と一緒に行動ログへ残り、ログを読める人が他人の予約を変えられてしまう。
 */
export default function BookingScreen() {
	const { bookingId, isNew, reply } = useLocalSearchParams<{ bookingId: string; isNew?: string; reply?: string }>();
	const { locale } = useLocale();
	const userId = useAuth().user?.id;
	const api = useBookingApi();
	const mine = useMyBookings(api);
	const saved = mine.items.find(({ id }) => id === bookingId);
	const token = saved?.token ?? null;
	const { data: booking, error, reload } = useLoad(token, (signal) => api.reservation(token!, signal));

	const leave = useLeave({ pathname: "/[locale]/bookings", params: { locale } });
	useAndroidHardwareBack(booking ? undefined : leave);

	// 支払いの画面（ブラウザ）から戻ってきたとき、前の画面から戻ってきたときに読み直す
	useEffect(() => {
		const subscription = AppState.addEventListener("change", (state) => state === "active" && reload());
		return () => subscription.remove();
	}, [reload]);
	// 手続きの結果は、決済の会社からの連絡で少し遅れて決まることがある
	const isHeld = booking?.status === "hold";
	useEffect(() => {
		if (!isHeld) return;
		const timer = setInterval(() => AppState.currentState === "active" && reload(), HOLD_RELOAD_MS);
		return () => clearInterval(timer);
	}, [isHeld, reload]);
	const isFirst = useRef(true);
	useFocusEffect(
		useCallback(() => {
			if (isFirst.current) isFirst.current = false;
			else reload();
		}, [reload]),
	);

	// 一覧の控えも、読んだ中身に合わせる
	useEffect(() => {
		if (!booking || !token || !userId) return;
		const { id, code, status, storeKey, restaurantId, storeName, timeZone, startMs, endMs, partySize, isPractice } =
			booking;
		void useBookingsStore.getState().upsert(userId, {
			id,
			code,
			status,
			storeKey,
			restaurantId,
			storeName,
			timeZone,
			startMs,
			endMs,
			partySize,
			isPractice,
			token,
		});
	}, [booking, token, userId]);

	const frame = { title: i18n.t("Booking.detailTitle"), onBack: leave, testID: "booking-detail-screen" };
	if (booking && token) {
		return (
			<BookingDetail
				api={api}
				token={token}
				booking={booking}
				isNew={isNew === "1"}
				isStale={error !== null}
				reply={readReply(reply)}
				onBack={leave}
				onChanged={reload}
				onStore={(restaurantId) =>
					router.push({ pathname: "/[locale]/restaurant/[restaurantId]/reserve", params: { locale, restaurantId } })
				}
				onReview={(restaurantId) =>
					router.push({ pathname: "/[locale]/restaurant/[restaurantId]/review", params: { locale, restaurantId } })
				}
			/>
		);
	}
	const failure = error ?? (saved ? null : mine.error);
	if (failure !== null && !isNotFound(failure)) {
		return (
			<BookingFailure
				{...frame}
				error={failure}
				onRetry={() => {
					mine.refresh();
					reload();
				}}
			/>
		);
	}
	if (failure !== null || (!saved && !mine.isLoading)) {
		return <BookingMissing {...frame} message={i18n.t("Booking.linkNotFoundTitle")} />;
	}
	return <BookingLoading {...frame} />;
}
