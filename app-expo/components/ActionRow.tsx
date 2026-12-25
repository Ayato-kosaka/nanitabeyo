import type { LucideIcon } from "lucide-react-native";
import React, { type ComponentType } from "react";
import { Pressable, StyleSheet, Text } from "react-native";
import { ForwardIcon } from "@/components/ForwardIcon";
import type { Palette } from "@/constants/Palette";
import { useAppTheme, useThemedStyles } from "@/contexts/ThemeProvider";
import { localeTextProps } from "@/features/restaurant/lib/writingDirection";
import { useHaptics } from "@/hooks/useHaptics";
import i18n from "@/lib/i18n";

/**
 * 押すと進む・操作できる 1 行（店舗情報の電話・住所、予約の変更など）。
 *
 * 【設計】主ボタンの次の操作は、塗りつぶしたボタンを重ねず、この行を縦に並べて示す。
 * 1 画面で強調するのは主ボタン 1 つだけにするため。
 */
export function ActionRow({
	icon: Icon,
	text,
	note,
	action: Action = ForwardIcon,
	tone = "plain",
	label = text,
	role = "button",
	isDisabled,
	isLast,
	onPress,
	testID,
}: {
	/** 省略すると、本文を左端にそろえる */
	icon?: LucideIcon;
	text: string;
	/** 本文の右に添える短い値 */
	note?: string;
	/** 右端のアイコン。既定は「進む」 */
	action?: ComponentType<{ size?: number; color?: string }>;
	/** danger は取消の操作だけ */
	tone?: "plain" | "danger";
	/** 読み上げ。既定は本文 */
	label?: string;
	role?: "button" | "link";
	isDisabled?: boolean;
	/** 最後の行には区切り線を付けない */
	isLast?: boolean;
	onPress: () => void;
	testID?: string;
}) {
	const styles = useThemedStyles(createStyles);
	const { colors } = useAppTheme();
	const { lightImpact } = useHaptics();
	const isDanger = tone === "danger";
	return (
		<Pressable
			style={({ pressed }) => [styles.row, isLast && styles.last, (pressed || isDisabled) && styles.faded]}
			onPress={() => {
				lightImpact();
				onPress();
			}}
			disabled={isDisabled}
			accessibilityRole={role}
			accessibilityState={{ disabled: isDisabled }}
			accessibilityLabel={label}
			testID={testID}>
			{Icon ? <Icon size={20} color={isDanger ? colors.dangerEmphasis : colors.textSecondary} /> : null}
			<Text {...localeTextProps(i18n.locale, [styles.text, isDanger && styles.danger])}>{text}</Text>
			{note ? <Text style={styles.note}>{note}</Text> : null}
			<Action size={18} color={colors.textTertiary} />
		</Pressable>
	);
}

const createStyles = (c: Palette) =>
	StyleSheet.create({
		row: {
			flexDirection: "row",
			alignItems: "center",
			gap: 12,
			minHeight: 52,
			paddingVertical: 12,
			borderBottomWidth: 1,
			borderBottomColor: c.divider,
		},
		last: { borderBottomWidth: 0 },
		faded: { opacity: 0.6 },
		text: { flex: 1, fontSize: 15, lineHeight: 22, color: c.textPrimaryAlt },
		danger: { color: c.dangerEmphasis },
		note: { fontSize: 13, color: c.textSecondary },
	});
