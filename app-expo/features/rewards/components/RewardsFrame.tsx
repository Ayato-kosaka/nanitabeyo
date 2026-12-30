import React, { type ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import { EmptyState } from "@/components/EmptyState";
import { ScreenHeader } from "@/components/ScreenHeader";
import { SkeletonShimmer } from "@/components/SkeletonShimmer";
import type { Palette } from "@/constants/Palette";
import { useThemedStyles } from "@/contexts/ThemeProvider";
import { BookingDirection } from "@/features/booking/components/BookingFrame";
import { useLeave } from "@/features/booking/hooks/useLeave";
import type { Loaded } from "@/features/booking/hooks/useLoad";
import { rewardsProblem } from "@/features/rewards/hooks/useRewardsApi";
import { useRewardsGate } from "@/features/rewards/hooks/useRewardsGate";
import { useAndroidHardwareBack } from "@/hooks/useAndroidHardwareBack";
import { useLocale } from "@/hooks/useLocale";
import i18n from "@/lib/i18n";

/** 報酬の画面の骨組み。見出しと戻る操作を置き、公開とログインを確認してから中身を描く */
export function RewardsFrame({
	title,
	parent,
	testID,
	children,
}: {
	title: string;
	/** リンクから直接開いたときに、戻る操作で移る画面 */
	parent: "/[locale]/(tabs)/profile" | "/[locale]/rewards";
	testID: string;
	children: (userId: string) => ReactNode;
}) {
	const styles = useThemedStyles(createStyles);
	const { locale } = useLocale();
	const userId = useRewardsGate();
	const leave = useLeave({ pathname: parent, params: { locale } });
	useAndroidHardwareBack(leave);
	return (
		<View style={styles.screen}>
			<ScreenHeader title={title} onPressBack={leave} testID={testID} />
			<BookingDirection>
				{userId ? <React.Fragment key={userId}>{children(userId)}</React.Fragment> : <RewardsLoading />}
			</BookingDirection>
		</View>
	);
}

/** 読み込み中・失敗・中身の出し分け。取り直しに失敗しても、見えている中身は残す */
export function RewardsLoaded<T>({
	loaded,
	testID,
	children,
}: {
	loaded: Loaded<T>;
	testID: string;
	children: (data: T) => ReactNode;
}) {
	const styles = useThemedStyles(createStyles);
	if (loaded.data) return <>{children(loaded.data)}</>;
	if (!loaded.error) return <RewardsLoading />;
	return (
		<View style={styles.center}>
			<EmptyState message="" error={rewardsProblem(loaded.error)} onRetry={loaded.reload} testID={`${testID}-error`} />
		</View>
	);
}

function RewardsLoading() {
	const styles = useThemedStyles(createStyles);
	return (
		<View style={styles.loading} accessibilityLabel={i18n.t("Booking.loading")} testID="rewards-loading">
			<SkeletonShimmer width="35%" height={16} borderRadius={6} />
			<SkeletonShimmer width="45%" height={28} borderRadius={6} />
			<SkeletonShimmer width="70%" height={16} borderRadius={6} />
		</View>
	);
}

const createStyles = (c: Palette) =>
	StyleSheet.create({
		screen: { flex: 1, backgroundColor: c.surface },
		center: { flex: 1, justifyContent: "center" },
		loading: { padding: 16, gap: 10 },
	});
