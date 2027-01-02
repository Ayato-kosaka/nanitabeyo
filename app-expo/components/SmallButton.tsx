import type { LucideIcon } from "lucide-react-native";
import React from "react";
import { Pressable, StyleSheet, Text } from "react-native";
import type { Palette } from "@/constants/Palette";
import { useAppTheme, useThemedStyles } from "@/contexts/ThemeProvider";

const HEIGHT = 28;
/** 見た目の高さ 28 に対し、押せる範囲を 44 にする */
const HIT_SLOP = { top: 8, bottom: 8, left: 4, right: 4 };

/**
 * 地図・電話など、画面の主要な操作ではない小さいボタン。
 *
 * #2404 【設計】ブランド色は、1 画面に 1 つの主要な操作だけに使う。それ以外の操作は無彩色の小型にする。
 */
export function SmallButton({
	icon: Icon,
	label,
	accessibilityLabel = label,
	onPress,
	testID,
}: {
	icon: LucideIcon;
	label: string;
	accessibilityLabel?: string;
	onPress: () => void;
	testID?: string;
}) {
	const styles = useThemedStyles(createStyles);
	const { colors } = useAppTheme();
	return (
		<Pressable
			onPress={onPress}
			hitSlop={HIT_SLOP}
			accessibilityRole="button"
			accessibilityLabel={accessibilityLabel}
			testID={testID}
			style={({ pressed }) => [styles.button, pressed && styles.pressed]}>
			<Icon size={13} color={colors.textSecondaryStrong} />
			<Text style={styles.label} numberOfLines={1}>
				{label}
			</Text>
		</Pressable>
	);
}

const createStyles = (c: Palette) =>
	StyleSheet.create({
		button: {
			flexDirection: "row",
			alignItems: "center",
			gap: 4,
			height: HEIGHT,
			paddingHorizontal: 10,
			borderRadius: HEIGHT / 2,
			backgroundColor: c.surfaceSubtle,
		},
		pressed: { opacity: 0.6 },
		label: { fontSize: 12, lineHeight: 16, fontWeight: "500", color: c.textSecondaryStrong },
	});
