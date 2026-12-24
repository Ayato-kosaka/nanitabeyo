import { ChevronRight } from "lucide-react-native";
import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import type { Palette } from "@/constants/Palette";
import { useAppTheme, useThemedStyles } from "@/contexts/ThemeProvider";
import { useBookingFormat } from "@/features/booking/lib/format";
import { noteKeyOf } from "@/features/booking/lib/status";
import type { MyBooking } from "@/features/booking/stores/useBookingsStore";
import { localeTextProps } from "@/features/restaurant/lib/writingDirection";
import { useHaptics } from "@/hooks/useHaptics";
import i18n from "@/lib/i18n";

/** 予約の一覧の 1 行。日時を先に、大きく出す */
export function BookingRow({ booking, onPress }: { booking: MyBooking; onPress: () => void }) {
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
				<Text style={styles.when}>{when}</Text>
				<Text {...localeTextProps(i18n.locale, styles.store)} numberOfLines={2}>
					{booking.storeName}
				</Text>
				<Text style={styles.note}>{note ? `${people}${i18n.t("Booking.listSeparator")}${note}` : people}</Text>
			</View>
			<ChevronRight size={20} color={colors.textTertiary} />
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
			paddingVertical: 14,
			borderBottomWidth: 1,
			borderBottomColor: c.divider,
		},
		pressed: { opacity: 0.6 },
		text: { flex: 1, gap: 2 },
		when: { fontSize: 16, lineHeight: 23, fontWeight: "700", color: c.textPrimaryAlt },
		store: { fontSize: 15, lineHeight: 22, color: c.textPrimaryAlt },
		note: { fontSize: 13, lineHeight: 19, color: c.textSecondary },
	});
