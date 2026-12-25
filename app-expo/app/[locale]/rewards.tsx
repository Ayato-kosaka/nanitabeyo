import type { MyRewards } from "@shared/contracts/ads";
import { router } from "expo-router";
import React, { useState } from "react";
import { RefreshControl, ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { EmptyState } from "@/components/EmptyState";
import { ScreenHeader } from "@/components/ScreenHeader";
import { SkeletonShimmer } from "@/components/SkeletonShimmer";
import type { Palette } from "@/constants/Palette";
import { useAuth } from "@/contexts/AuthProvider";
import { useSnackbar } from "@/contexts/SnackbarProvider";
import { useAppTheme, useThemedStyles } from "@/contexts/ThemeProvider";
import { BookingDirection } from "@/features/booking/components/BookingFrame";
import { useLeave } from "@/features/booking/hooks/useLeave";
import { useLoad } from "@/features/booking/hooks/useLoad";
import { RewardsView } from "@/features/rewards/components/RewardsView";
import { isTermsChanged, rewardsProblem, useRewardsApi } from "@/features/rewards/hooks/useRewardsApi";
import { useAndroidHardwareBack } from "@/hooks/useAndroidHardwareBack";
import { useLocale } from "@/hooks/useLocale";
import { isGuestUser } from "@/lib/authGuest";
import i18n from "@/lib/i18n";

/** #2197 投稿の募集と報酬。マイページから開く */
export default function RewardsScreen() {
	const styles = useThemedStyles(createStyles);
	const { colors } = useAppTheme();
	const { locale } = useLocale();
	const insets = useSafeAreaInsets();
	const { user, isAuthResolved } = useAuth();
	const { showSnackbar } = useSnackbar();
	const api = useRewardsApi();
	const userId = user && !isGuestUser(user) ? user.id : null;
	const mine = useLoad(userId && `rewards:${userId}`, (signal) => api.mine(signal));
	const open = useLoad(userId && "campaigns", (signal) => api.open(signal));
	const [registered, setRegistered] = useState<MyRewards | null>(null);
	const [isRegistering, setIsRegistering] = useState(false);
	const leave = useLeave({ pathname: "/[locale]/(tabs)/profile", params: { locale } });
	useAndroidHardwareBack(leave);

	const rewards = registered ?? mine.data;
	const reload = () => {
		setRegistered(null);
		mine.reload();
		open.reload();
	};
	const register = async (ruleVersion: number) => {
		setIsRegistering(true);
		try {
			setRegistered(await api.register(ruleVersion));
			showSnackbar(i18n.t("Rewards.registered"));
		} catch (error) {
			showSnackbar(rewardsProblem(error));
			if (isTermsChanged(error)) reload();
		} finally {
			setIsRegistering(false);
		}
	};
	const body = () => {
		if (isAuthResolved && !userId) {
			return (
				<View style={styles.center}>
					<EmptyState
						variant="plain"
						message={i18n.t("Rewards.guest")}
						actionLabel={i18n.t("auth.btn_login")}
						onAction={() =>
							router.push({ pathname: "/[locale]/auth/login", params: { locale, next: `/${locale}/rewards` } })
						}
						testID="rewards-guest"
					/>
				</View>
			);
		}
		if (!rewards) {
			return mine.error ? (
				<View style={styles.center}>
					<EmptyState
						variant="plain"
						message=""
						error={rewardsProblem(mine.error)}
						onRetry={reload}
						testID="rewards-error"
					/>
				</View>
			) : (
				<View style={styles.content} accessibilityLabel={i18n.t("Booking.loading")} testID="rewards-loading">
					<SkeletonShimmer width="40%" height={20} borderRadius={6} />
					<SkeletonShimmer width="55%" height={36} borderRadius={6} />
					<SkeletonShimmer width="100%" height={64} borderRadius={12} />
					<SkeletonShimmer width="100%" height={64} borderRadius={12} />
				</View>
			);
		}
		return (
			<ScrollView
				contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + 32 }]}
				refreshControl={<RefreshControl refreshing={false} onRefresh={reload} tintColor={colors.textSecondary} />}
				testID="rewards-list">
				<RewardsView
					rewards={rewards}
					campaigns={open.data?.items ?? null}
					isRegistering={isRegistering}
					onRegister={(ruleVersion) => void register(ruleVersion)}
					onOpenPost={(id) => router.push({ pathname: "/[locale]/post/[id]", params: { locale, id } })}
					onOpenRestaurant={(restaurantId) =>
						router.push({ pathname: "/[locale]/restaurant/[restaurantId]", params: { locale, restaurantId } })
					}
					onWritePost={(restaurantId) =>
						router.push({ pathname: "/[locale]/restaurant/[restaurantId]/review", params: { locale, restaurantId } })
					}
				/>
			</ScrollView>
		);
	};
	return (
		<View style={styles.screen}>
			<ScreenHeader title={i18n.t("Rewards.title")} onPressBack={leave} testID="rewards-screen" />
			<BookingDirection>{body()}</BookingDirection>
		</View>
	);
}

const createStyles = (c: Palette) =>
	StyleSheet.create({
		screen: { flex: 1, backgroundColor: c.surface },
		center: { flex: 1, justifyContent: "center", padding: 16 },
		content: { width: "100%", maxWidth: 640, alignSelf: "center", padding: 16, gap: 28 },
	});
