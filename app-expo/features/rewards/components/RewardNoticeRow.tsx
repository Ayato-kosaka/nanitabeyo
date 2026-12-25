import { rewardNoticeText, type RewardNoticeKind } from "@shared/domain/ads/notice";
import { noticeLanguageOf } from "@shared/domain/guestNotice";
import { CircleAlert, HandCoins } from "lucide-react-native";
import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import type { Palette } from "@/constants/Palette";
import { useAppTheme, useThemedStyles } from "@/contexts/ThemeProvider";
import { localeTextProps } from "@/features/restaurant/lib/writingDirection";
import { dateStringToTimestamp } from "@/lib/frontend-utils";

/** «お知らせ» の一覧に並ぶ、報酬の確定・振込の通知 1 件 */
export function RewardNoticeRow({
	kind,
	createdAt,
	locale,
	onPress,
}: {
	kind: RewardNoticeKind;
	createdAt: string;
	locale: string;
	onPress: () => void;
}) {
	const styles = useThemedStyles(createStyles);
	const { colors } = useAppTheme();
	const language = noticeLanguageOf(locale);
	const [title, text, time] = [
		rewardNoticeText("title", language),
		rewardNoticeText(kind, language),
		dateStringToTimestamp(createdAt),
	];
	const Icon = kind === "payout_failed" ? CircleAlert : HandCoins;
	return (
		<Pressable
			onPress={onPress}
			accessibilityRole="button"
			accessibilityLabel={`${title} ${text} ${time}`}
			testID={`notification-item-${kind}`}
			style={({ pressed }) => [styles.row, pressed && styles.pressed]}>
			<View style={styles.icon}>
				<Icon size={22} color={colors.textPrimaryAlt} />
			</View>
			<View style={styles.body}>
				<Text {...localeTextProps(locale, styles.title)}>{title}</Text>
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
		title: { fontSize: 15, lineHeight: 20, fontWeight: "700", color: c.textPrimary },
		text: { fontSize: 14, lineHeight: 20, color: c.textSecondaryStrong },
		time: { fontSize: 13, lineHeight: 18, fontWeight: "500", color: c.textSecondary },
	});
