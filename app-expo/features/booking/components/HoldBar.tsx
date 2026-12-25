import { remainingUntil } from "@shared/domain/guestBooking";
import { CalendarCheck } from "lucide-react-native";
import React, { useEffect } from "react";
import { AccessibilityInfo, Pressable, StyleSheet, Text, View } from "react-native";
import type { Palette } from "@/constants/Palette";
import { useAppTheme, useThemedStyles } from "@/contexts/ThemeProvider";
import { useNow } from "@/features/booking/hooks/useNow";
import { useBookingFormat } from "@/features/booking/lib/format";
import { localeTextProps } from "@/features/restaurant/lib/writingDirection";
import i18n from "@/lib/i18n";

/**
 * 選んだ日時と人数、席を確保している残り時間。入力の間は常に上に表示する。
 * 残り時間は毎秒読み上げない。読み上げるのは、残りわずかになったときと終了したときだけ。
 */
export function HoldBar({
	summary,
	choice,
	benefit,
	expiresMs,
	onChange,
	onExtend,
	isExtending,
}: {
	summary: string;
	/** 選んだコースと席（「旬の串焼きコース・テーブル席」）。選ぶ画面では null */
	choice: string | null;
	/** 選んだ特典。`name` は、割引に店舗が付けた名称（「平日限定のお会計割引クーポン」） */
	benefit: { headline: string; name: string | null } | null;
	expiresMs: number;
	onChange: () => void;
	onExtend: () => void;
	isExtending: boolean;
}) {
	const styles = useThemedStyles(createStyles);
	const { colors } = useAppTheme();
	const { left } = useBookingFormat();
	const now = useNow(true);
	const { isShort, isOver } = remainingUntil(expiresMs, now);
	useEffect(() => {
		if (isOver) AccessibilityInfo.announceForAccessibility(i18n.t("Booking.holdOverTitle"));
		else if (isShort) AccessibilityInfo.announceForAccessibility(i18n.t("Booking.holdLeft", { left: "2:00" }));
	}, [isShort, isOver]);
	return (
		<View style={styles.bar}>
			<View style={styles.row}>
				<CalendarCheck size={20} color={colors.brand} />
				<Text style={styles.summary} testID="booking-hold-summary">
					{summary}
				</Text>
				<Pressable onPress={onChange} accessibilityRole="button" style={styles.link} testID="booking-hold-change">
					<Text style={styles.linkText}>{i18n.t("Booking.change")}</Text>
				</Pressable>
			</View>
			{choice ? (
				<Text {...localeTextProps(i18n.locale, styles.detail)} testID="booking-hold-choice">
					{choice}
				</Text>
			) : null}
			{benefit ? (
				<Text {...localeTextProps(i18n.locale, styles.detail)} testID="booking-hold-benefit">
					{[i18n.t("Booking.coupon.using", { benefit: benefit.headline }), benefit.name].filter(Boolean).join("\n")}
				</Text>
			) : null}
			{!isOver ? (
				<View style={styles.row}>
					<Text style={[styles.left, isShort && styles.leftShort]} testID="booking-hold-left">
						{i18n.t("Booking.holdLeft", { left: left(expiresMs, now) })}
					</Text>
					{isShort ? (
						<Pressable
							onPress={onExtend}
							disabled={isExtending}
							accessibilityRole="button"
							accessibilityState={{ disabled: isExtending }}
							style={styles.link}
							testID="booking-hold-extend">
							<Text style={styles.linkText}>{i18n.t("Booking.holdExtend")}</Text>
						</Pressable>
					) : null}
				</View>
			) : null}
		</View>
	);
}

const createStyles = (c: Palette) =>
	StyleSheet.create({
		bar: {
			paddingHorizontal: 16,
			paddingTop: 4,
			paddingBottom: 8,
			borderBottomWidth: 1,
			borderBottomColor: c.divider,
			backgroundColor: c.surface,
		},
		row: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
		summary: { flex: 1, fontSize: 15, lineHeight: 22, fontWeight: "700", color: c.textPrimaryAlt },
		detail: { fontSize: 13, lineHeight: 20, color: c.textSecondaryStrong },
		left: { flexShrink: 1, fontSize: 13, lineHeight: 20, color: c.textSecondary },
		leftShort: { fontWeight: "700", color: c.warningText },
		link: {
			minWidth: 44,
			minHeight: 44,
			justifyContent: "center",
			alignItems: "flex-end",
			paddingHorizontal: 4,
		},
		linkText: { fontSize: 14, fontWeight: "600", color: c.brand },
	});
