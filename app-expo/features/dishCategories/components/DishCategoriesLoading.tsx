/*
料理提案（dish-categories）の取得中に出す全画面ローディング。
画面の面へ直接置き、箱で囲まない。
*/
import React from "react";
import { View, Text, StyleSheet } from "react-native";
import { Image } from "expo-image";
import i18n from "@/lib/i18n";
import { LoadingIndicator } from "@/components/LoadingIndicator";
import { type Palette } from "@/constants/Palette";
import { useThemedStyles } from "@/contexts/ThemeProvider";

export const DishCategoriesLoading = () => {
	const styles = useThemedStyles(createStyles);

	return (
		<View style={styles.loadingContainer}>
			<View style={styles.loadingContent}>
				<View style={styles.loadingIconContainer}>
					<Image
						source={require("@/assets/images/icon.webp")}
						style={styles.loadingIcon}
						contentFit="cover"
						transition={0}
						cachePolicy={"memory-disk"}
					/>
				</View>
				<LoadingIndicator size="large" style={styles.loadingSpinner} />
				<Text style={styles.loadingTitle}>{i18n.t("DishCategories.Loading.title")}</Text>
				<Text style={styles.loadingSubtitle}>{i18n.t("DishCategories.Loading.subtitle")}</Text>
			</View>
		</View>
	);
};

const createStyles = (colors: Palette) =>
	StyleSheet.create({
		loadingContainer: {
			flex: 1,
			backgroundColor: colors.surface,
			justifyContent: "center",
			alignItems: "center",
			paddingHorizontal: 32,
		},
		loadingContent: {
			alignItems: "center",
			width: "100%",
			maxWidth: 320,
		},
		loadingIconContainer: {
			marginBottom: 16,
		},
		loadingIcon: {
			width: 64,
			height: 64,
		},
		loadingSpinner: {
			marginBottom: 24,
		},
		loadingTitle: {
			fontSize: 18,
			fontWeight: "700",
			color: colors.textPrimary,
			textAlign: "center",
			marginBottom: 8,
			letterSpacing: -0.3,
		},
		loadingSubtitle: {
			fontSize: 16,
			color: colors.textSecondary,
			textAlign: "center",
			fontWeight: "500",
		},
	});
