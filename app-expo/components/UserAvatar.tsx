import { Image } from "expo-image";
import { Store, UserRound } from "lucide-react-native";
import React from "react";
import { StyleSheet, View } from "react-native";

import type { Palette } from "@/constants/Palette";
import { useAppTheme, useThemedStyles } from "@/contexts/ThemeProvider";
import { getCacheKeyForImage } from "@/lib/image";

/** 行の先頭に置く、丸い画像。画像が無い利用者と店舗は、アイコンにする。隣に名前があるため、読み上げない */
export function UserAvatar({ uri, size, isStore = false }: { uri?: string | null; size: number; isStore?: boolean }) {
	const styles = useThemedStyles(createStyles);
	const { colors } = useAppTheme();
	const circle = { width: size, height: size, borderRadius: size / 2 };
	if (uri) {
		return (
			<Image
				source={{ uri, cacheKey: getCacheKeyForImage(uri) }}
				style={[styles.circle, circle]}
				accessible={false}
				accessibilityLabel=""
			/>
		);
	}
	const Icon = isStore ? Store : UserRound;
	return (
		<View style={[styles.circle, circle]} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
			<Icon size={size * 0.55} color={colors.textSecondary} />
		</View>
	);
}

const createStyles = (c: Palette) =>
	StyleSheet.create({
		circle: { alignItems: "center", justifyContent: "center", backgroundColor: c.surfaceSubtle },
	});
