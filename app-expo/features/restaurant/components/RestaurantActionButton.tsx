import React from "react";
import { Pressable, StyleSheet, Text } from "react-native";
import type { LucideIcon } from "lucide-react-native";
import type { Palette } from "@/constants/Palette";
import { useAppTheme, useThemedStyles } from "@/contexts/ThemeProvider";

type Props = {
	label: string;
	icon: LucideIcon;
	onPress: () => void;
	accessibilityLabel?: string;
	/** リンク先が別の場所（外部のアプリ・サイト）のときは "link" */
	accessibilityRole?: "button" | "link";
	testID?: string;
};

/** #2194 店のページの «2 つ目以降の操作»。赤は下の主ボタンだけが使うので、こちらは灰にする */
export function RestaurantActionButton({
	label,
	icon: Icon,
	onPress,
	accessibilityLabel,
	accessibilityRole = "button",
	testID,
}: Props) {
	const styles = useThemedStyles(createStyles);
	const { colors } = useAppTheme();
	return (
		<Pressable
			style={({ pressed }) => [styles.button, pressed && styles.pressed]}
			onPress={onPress}
			accessibilityRole={accessibilityRole}
			accessibilityLabel={accessibilityLabel ?? label}
			testID={testID}>
			<Icon size={16} color={colors.textSecondaryStrong} />
			<Text style={styles.label}>{label}</Text>
		</Pressable>
	);
}

const createStyles = (c: Palette) =>
	StyleSheet.create({
		button: {
			flexDirection: "row",
			alignItems: "center",
			justifyContent: "center",
			gap: 6,
			minHeight: 44,
			paddingHorizontal: 14,
			borderRadius: 12,
			backgroundColor: c.surfaceSubtle,
		},
		pressed: { opacity: 0.7 },
		label: { fontSize: 14, fontWeight: "600", color: c.textSecondaryStrong, flexShrink: 1 },
	});
