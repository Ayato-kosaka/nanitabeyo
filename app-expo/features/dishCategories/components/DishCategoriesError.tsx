/*
料理提案（dish-categories）の取得失敗時に出す全画面エラー。
画面の面へ直接置き、箱で囲まない。
*/
import React from "react";
import { View, Text, StyleSheet, TouchableOpacity } from "react-native";
import i18n from "@/lib/i18n";
import { useHaptics } from "@/hooks/useHaptics";
import { LoadingIndicator } from "@/components/LoadingIndicator";
import { FixedColors, type Palette } from "@/constants/Palette";
import { useThemedStyles } from "@/contexts/ThemeProvider";

// #1499 【仕様】取得失敗時に、画面を離れず同じ条件でその場で再試行できるボタンを出す。
// 再試行中は onRetry 側（呼び出し元の dishCategories.tsx）が isRetrying を true にし、二重発火を防ぐ。
export const DishCategoriesError = ({
	error,
	onBack,
	onRetry,
	isRetrying = false,
}: {
	error: string;
	onBack: () => void;
	onRetry: () => void;
	isRetrying?: boolean;
}) => {
	const { lightImpact } = useHaptics();
	const styles = useThemedStyles(createStyles);

	const handleBack = () => {
		lightImpact();
		onBack();
	};

	const handleRetry = () => {
		if (isRetrying) return;
		lightImpact();
		onRetry();
	};

	return (
		<View style={styles.errorContainer} testID="dish-categories-error">
			<View style={styles.errorContent}>
				<Text style={styles.errorText} testID="dish-categories-error-message">
					{error}
				</Text>
				<TouchableOpacity
					style={[styles.retryButton, isRetrying && styles.retryButtonDisabled]}
					onPress={handleRetry}
					disabled={isRetrying}
					accessibilityRole="button"
					accessibilityState={{ disabled: isRetrying, busy: isRetrying }}
					testID="dish-categories-error-retry">
					{isRetrying ? (
						<LoadingIndicator size="small" />
					) : (
						<Text style={styles.retryButtonText}>{i18n.t("Common.retry")}</Text>
					)}
				</TouchableOpacity>
				<TouchableOpacity style={styles.backButton} onPress={handleBack} testID="dish-categories-error-back">
					<Text style={styles.backButtonText}>{i18n.t("Common.back")}</Text>
				</TouchableOpacity>
			</View>
		</View>
	);
};

const createStyles = (colors: Palette) =>
	StyleSheet.create({
		errorContainer: {
			flex: 1,
			backgroundColor: colors.surface,
			justifyContent: "center",
			alignItems: "center",
			paddingHorizontal: 24,
		},
		errorContent: {
			alignItems: "center",
			width: "100%",
			maxWidth: 320,
		},
		errorText: {
			fontSize: 16,
			color: colors.dangerStrong,
			textAlign: "center",
			marginBottom: 24,
			lineHeight: 24,
			fontWeight: "500",
		},
		retryButton: {
			backgroundColor: colors.brand,
			paddingHorizontal: 24,
			paddingVertical: 16,
			borderRadius: 16,
			minWidth: 140,
			alignItems: "center",
			justifyContent: "center",
		},
		retryButtonDisabled: {
			opacity: 0.6,
		},
		retryButtonText: {
			fontSize: 16,
			// ブランド色で塗った CTA の上の文字。地（colors.brand）がライト / ダークで変わらないため文字も振らない
			color: FixedColors.onFilled,
			fontWeight: "600",
			letterSpacing: 0.3,
		},
		backButton: {
			marginTop: 16,
			paddingHorizontal: 24,
			paddingVertical: 12,
		},
		backButtonText: {
			fontSize: 14,
			color: colors.textSecondary,
			fontWeight: "500",
		},
	});
