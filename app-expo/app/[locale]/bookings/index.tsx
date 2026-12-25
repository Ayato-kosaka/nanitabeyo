import { router, useLocalSearchParams } from "expo-router";
import React from "react";
import { StyleSheet, View } from "react-native";
import { ScreenHeader } from "@/components/ScreenHeader";
import type { Palette } from "@/constants/Palette";
import { useThemedStyles } from "@/contexts/ThemeProvider";
import { BookingDirection } from "@/features/booking/components/BookingFrame";
import { MyBookings } from "@/features/booking/components/MyBookings";
import { useBookingApi } from "@/features/booking/hooks/useBookingApi";
import { useLeave } from "@/features/booking/hooks/useLeave";
import { useAndroidHardwareBack } from "@/hooks/useAndroidHardwareBack";
import { useLocale } from "@/hooks/useLocale";
import i18n from "@/lib/i18n";

/** #2194 予約の一覧。マイページの «予約» から入る */
export default function BookingsScreen() {
	const styles = useThemedStyles(createStyles);
	const { locale } = useLocale();
	const { waiting } = useLocalSearchParams<{ waiting?: string }>();
	const api = useBookingApi();
	const leave = useLeave({ pathname: "/[locale]/(tabs)/profile", params: { locale } });
	useAndroidHardwareBack(leave);
	const open = (bookingId: string, isNew?: "1") =>
		router.push({ pathname: "/[locale]/bookings/[bookingId]", params: { locale, bookingId, isNew } });
	return (
		<View style={styles.screen}>
			<ScreenHeader title={i18n.t("Booking.listTitle")} onPressBack={leave} testID="bookings-screen" />
			<BookingDirection>
				<MyBookings
					api={api}
					isWaitAdded={waiting === "1"}
					onOpen={(id) => open(id)}
					onAccepted={({ id }) => open(id, "1")}
					onSearch={() => router.navigate({ pathname: "/[locale]/(tabs)/search", params: { locale } })}
				/>
			</BookingDirection>
		</View>
	);
}

const createStyles = (c: Palette) =>
	StyleSheet.create({
		screen: { flex: 1, backgroundColor: c.background },
	});
