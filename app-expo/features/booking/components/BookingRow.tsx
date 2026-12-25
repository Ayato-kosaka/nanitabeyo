import React from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { ForwardIcon } from "@/components/ForwardIcon";
import type { Palette } from "@/constants/Palette";
import { useAppTheme, useThemedStyles } from "@/contexts/ThemeProvider";
import { StoreLine } from "@/features/booking/components/StoreLine";
import type { BookingApi } from "@/features/booking/hooks/useBookingApi";
import { useBookingFormat } from "@/features/booking/lib/format";
import { noteKeyOf } from "@/features/booking/lib/status";
import type { MyBooking } from "@/features/booking/stores/useBookingsStore";
import { useHaptics } from "@/hooks/useHaptics";
import i18n from "@/lib/i18n";

/** 予約の一覧の 1 件。料理のサムネイルに、日時・店舗名・人数を添える */
export function BookingRow({
	api,
	booking,
	onPress,
}: {
	api: Pick<BookingApi, "thumbnail">;
	booking: MyBooking;
	onPress: () => void;
}) {
	const styles = useThemedStyles(createStyles);
	const { colors } = useAppTheme();
	const { lightImpact } = useHaptics();
	const format = useBookingFormat();
	const noteKey = noteKeyOf(booking);
	const when = format.dateTime(booking.startMs, booking.timeZone);
	const people = format.people(booking.partySize);
	const note = [noteKey && i18n.t(`Booking.${noteKey}`), booking.isPractice && i18n.t("Booking.practiceShort")]
		.filter(Boolean)
		.join(i18n.t("Booking.listSeparator"));
	return (
		<Pressable
			onPress={() => {
				lightImpact();
				onPress();
			}}
			accessibilityRole="link"
			accessibilityLabel={[when, booking.storeName, people, note].filter(Boolean).join(" ")}
			style={({ pressed }) => [styles.row, pressed && styles.pressed]}
			testID={`booking-row-${booking.id}`}>
			<View style={styles.text}>
				<StoreLine
					api={api}
					restaurantId={booking.restaurantId}
					title={when}
					storeName={booking.storeName}
					note={note ? `${people}${i18n.t("Booking.listSeparator")}${note}` : people}
				/>
			</View>
			<ForwardIcon size={20} color={colors.textTertiary} />
		</Pressable>
	);
}

const createStyles = (c: Palette) =>
	StyleSheet.create({
		row: {
			flexDirection: "row",
			alignItems: "center",
			gap: 12,
			minHeight: 64,
			paddingVertical: 12,
			borderBottomWidth: 1,
			borderBottomColor: c.divider,
		},
		pressed: { opacity: 0.6 },
		text: { flex: 1 },
	});
