import React from "react";
import { StyleSheet, Text, TouchableOpacity } from "react-native";
import type { Palette } from "@/constants/Palette";
import { useThemedStyles } from "@/contexts/ThemeProvider";
import i18n from "@/lib/i18n";

/**
 * 読み込みに失敗した所に置く「再試行」。店舗詳細と予約の画面では、すべてこのボタンを使う。
 *
 * 【設計】主ボタンではないため塗りつぶさない（docs/design-guidelines.md §1）。
 * 「戻る」「店舗を探す」などの副次的なボタンと同じく、白い地に細い枠を付ける。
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
			borderRadius: 8,
			borderWidth: 1,
			borderColor: c.border,
			backgroundColor: c.surface,
		},
		label: { fontSize: 15, fontWeight: "600", color: c.textPrimaryAlt },
	});
