import { guestNoticeText, noticeLanguageOf } from "@shared/domain/guestNotice";
import type { NotificationBooking, NotificationResponse } from "@shared/api/v1/res";
import type { GuestNoticeKind } from "@shared/domain/guestNotice";
import { CalendarCheck, CalendarX, Camera, type LucideIcon } from "lucide-react-native";
import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import type { Palette } from "@/constants/Palette";
import { useAppTheme, useThemedStyles } from "@/contexts/ThemeProvider";
import { localeTextProps } from "@/features/restaurant/lib/writingDirection";
import { dateStringToTimestamp } from "@/lib/frontend-utils";

const ICONS: Partial<Record<GuestNoticeKind, LucideIcon>> = {
	cancelled: CalendarX,
	closure: CalendarX,
	request_declined: CalendarX,
	visit_followup: Camera,
};

/** «お知らせ» の一覧に並ぶ、予約の通知 1 件。店名と、いまの予約の日時・人数で書く */
export function BookingNoticeRow({
	notification,
	booking,
	locale,
	onPress,
}: {
	notification: Pick<NotificationResponse, "action_type" | "created_at">;
	booking: NotificationBooking;
	locale: string;
	onPress: () => void;
}) {
	const styles = useThemedStyles(createStyles);
	const { colors } = useAppTheme();
	const kind = notification.action_type as GuestNoticeKind;
	const Icon = ICONS[kind] ?? CalendarCheck;
	const text = guestNoticeText(kind, booking, noticeLanguageOf(locale));
	const time = dateStringToTimestamp(notification.created_at);
	return (
		<Pressable
			onPress={onPress}
			accessibilityRole="button"
			accessibilityLabel={`${booking.storeName} ${text} ${time}`}
			testID={`notification-item-${kind}`}
			style={({ pressed }) => [styles.row, pressed && styles.pressed]}>
			<View style={styles.icon}>
				<Icon size={22} color={colors.textPrimaryAlt} />
			</View>
			<View style={styles.body}>
				<Text {...localeTextProps(locale, styles.store)} numberOfLines={1}>
					{booking.storeName}
				</Text>
				<Text {...localeTextProps(locale, styles.text)}>{text}</Text>
				<Text {...localeTextProps(locale, styles.time)}>{time}</Text>
			</View>
		</Pressable>
	);
}

const createStyles = (c: Palette) =>
	StyleSheet.create({
		row: {
			flexDirection: "row",
			gap: 12,
			paddingVertical: 12,
			borderBottomWidth: 1,
			borderBottomColor: c.divider,
			backgroundColor: c.surface,
		},
		pressed: { opacity: 0.6 },
		icon: {
			width: 50,
			height: 50,
			borderRadius: 25,
			alignItems: "center",
			justifyContent: "center",
			backgroundColor: c.surfaceSubtle,
		},
		body: { flex: 1, gap: 2 },
		store: { fontSize: 15, lineHeight: 20, fontWeight: "700", color: c.textPrimary },
		text: { fontSize: 14, lineHeight: 20, color: c.textSecondaryStrong },
		time: { fontSize: 13, lineHeight: 18, fontWeight: "500", color: c.textSecondary },
	});
