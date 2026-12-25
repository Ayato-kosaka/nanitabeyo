import type { LucideIcon } from "lucide-react-native";
import React from "react";
import { Pressable, StyleSheet, Text } from "react-native";
import { FixedColors, type Palette } from "@/constants/Palette";
import { useAppTheme, useThemedStyles } from "@/contexts/ThemeProvider";

/** 見た目の高さ 28 に対し、押せる範囲を 44 にする */
export const SMALL_BUTTON_HEIGHT = 28;
const HIT_SLOP = { top: 8, bottom: 8, left: 4, right: 4 };

/**
 * 地図・電話など、画面の主要操作ではない小さなボタン。
 *
 * #2234 / #2235 【設計】ブランド色は、1 画面に 1 つの主要操作（「予約する」など）だけに使う。それ以外の操作は無彩色の小型にする。
 */
export function SmallButton({
	icon: Icon,
	label,
	accessibilityLabel,
	onPress,
	isOnMap = false,
	testID,
}: {
	icon: LucideIcon;
	label: string;
	accessibilityLabel?: string;
	onPress: () => void;
	/** 地図の上に置く。地図は常に明るい配色のため、白い地と影で固定する */
	isOnMap?: boolean;
	testID?: string;
}) {
	const styles = useThemedStyles(createStyles);
	const { colors } = useAppTheme();
	return (
		<Pressable
			onPress={onPress}
			hitSlop={HIT_SLOP}
			accessibilityRole="button"
			accessibilityLabel={accessibilityLabel ?? label}
			testID={testID}
			style={({ pressed }) => [styles.button, isOnMap && styles.onMap, pressed && styles.pressed]}>
			<Icon size={13} color={isOnMap ? FixedColors.mapMarkerLabel : colors.textSecondaryStrong} />
			<Text style={[styles.label, isOnMap && styles.labelOnMap]} numberOfLines={1}>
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
			height: SMALL_BUTTON_HEIGHT,
			paddingHorizontal: 10,
			borderRadius: SMALL_BUTTON_HEIGHT / 2,
			backgroundColor: c.surfaceSubtle,
		},
		onMap: {
			backgroundColor: FixedColors.mapMarkerSurface,
			shadowColor: FixedColors.shadow,
			shadowOffset: { width: 0, height: 1 },
			shadowOpacity: 0.25,
			shadowRadius: 3,
			elevation: 3,
		},
		pressed: { opacity: 0.6 },
		label: { fontSize: 12, lineHeight: 16, fontWeight: "500", color: c.textSecondaryStrong },
		labelOnMap: { color: FixedColors.mapMarkerLabel },
	});
