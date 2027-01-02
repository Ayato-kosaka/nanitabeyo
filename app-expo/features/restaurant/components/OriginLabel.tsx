import type { MediaOrigin } from "@shared/domain/dishCards";
import React from "react";
import { StyleSheet, Text, View } from "react-native";
import { FixedColors } from "@/constants/Palette";
import { originText } from "@/features/restaurant/lib/dishes";

/** 写真・動画の出所（店舗／店舗が追加）。お客様の投稿には何も付けない。`isLarge` は全画面の再生用 */
export function OriginLabel({
	origin,
	isLarge = false,
	testID,
}: {
	origin: MediaOrigin;
	isLarge?: boolean;
	testID?: string;
}) {
	const text = originText(origin);
	if (text === null) return null;
	const isAdded = origin === "added";
	return (
		<View style={[styles.label, isLarge && styles.labelLarge, isAdded && styles.labelAdded]} testID={testID}>
			<Text style={[styles.text, isLarge && styles.textLarge, isAdded && styles.textAdded]} numberOfLines={1}>
				{text}
			</Text>
		</View>
	);
}

const styles = StyleSheet.create({
	label: {
		maxWidth: "100%",
		height: 18,
		paddingHorizontal: 5,
		borderRadius: 4,
		backgroundColor: FixedColors.storeFill,
	},
	labelLarge: { height: 24, paddingHorizontal: 8 },
	labelAdded: { backgroundColor: FixedColors.onMedia },
	text: { fontSize: 10.5, lineHeight: 18, fontWeight: "700", color: FixedColors.onMedia },
	textLarge: { fontSize: 12, lineHeight: 24 },
	textAdded: { color: FixedColors.storeAddedText },
});
