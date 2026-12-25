import React from "react";
import { StyleSheet, Text, TouchableOpacity } from "react-native";
import type { Palette } from "@/constants/Palette";
import { useThemedStyles } from "@/contexts/ThemeProvider";
import i18n from "@/lib/i18n";

/**
 * 読み込みに失敗した所に置く「再試行」。店舗詳細と予約の画面では、すべてこのボタンを使う。
 *
 * 【設計】主ボタンではないため灰色にする（docs/design-guidelines.md §1）。
 */
export function RetryButton({ onPress, testID }: { onPress: () => void; testID?: string }) {
	const styles = useThemedStyles(createStyles);
	return (
		<TouchableOpacity onPress={onPress} accessibilityRole="button" style={styles.button} testID={testID}>
			<Text style={styles.label}>{i18n.t("Common.retry")}</Text>
		</TouchableOpacity>
	);
}

const createStyles = (c: Palette) =>
	StyleSheet.create({
		button: {
			alignSelf: "center",
			minHeight: 44,
			justifyContent: "center",
			paddingHorizontal: 20,
			borderRadius: 12,
			backgroundColor: c.surfaceSunken,
		},
		label: { fontSize: 14, fontWeight: "600", color: c.textSecondaryStrong },
	});
