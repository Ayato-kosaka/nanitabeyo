import React, { type ReactNode } from "react";
import { StyleSheet, Text, View } from "react-native";
import type { Palette } from "@/constants/Palette";
import { useThemedStyles } from "@/contexts/ThemeProvider";

type Props = {
	title: string;
	/** 見出しの右端に置く操作（«すべて見る» など） */
	action?: ReactNode;
	children: ReactNode;
	testID?: string;
};

/**
 * #2194 店のページの 1 区画（上の罫線 + 見出し + 中身）。
 *
 * 区画の間の線はここだけが描く。中身を持たない区画は **この部品ごと** 描かないこと
 * （見出しだけ・線だけが残ると «情報が無い» と言っているのと同じになる）。
 */
export function RestaurantSection({ title, action, children, testID }: Props) {
	const styles = useThemedStyles(createStyles);
	return (
		<View style={styles.section} testID={testID}>
			<View style={styles.header}>
				<Text style={styles.title} accessibilityRole="header">
					{title}
				</Text>
				{action}
			</View>
			{children}
		</View>
	);
}

const createStyles = (c: Palette) =>
	StyleSheet.create({
		section: {
			marginHorizontal: 16,
			paddingVertical: 16,
			borderTopWidth: 1,
			borderTopColor: c.borderMuted,
		},
		header: {
			flexDirection: "row",
			alignItems: "center",
			justifyContent: "space-between",
			marginBottom: 8,
		},
		title: {
			fontSize: 15,
			fontWeight: "700",
			color: c.textPrimaryAlt,
		},
	});
