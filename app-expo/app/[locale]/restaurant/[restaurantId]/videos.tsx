import { useLocalSearchParams } from "expo-router";
import { X } from "lucide-react-native";
import React, { useEffect } from "react";
import { StyleSheet, Text, TouchableOpacity, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { shallow } from "zustand/shallow";
import { LoadingIndicator } from "@/components/LoadingIndicator";
import { FixedColors } from "@/constants/Palette";
import { useLeave } from "@/features/booking/hooks/useLeave";
import { useLoad } from "@/features/booking/hooks/useLoad";
import { useLeaveWhenAllBlocked } from "@/features/dishMedia/hooks/useLeaveWhenAllBlocked";
import { FeedDishMediaViewer } from "@/features/map/components/FeedDishMediaViewer";
import { useStorePageApi } from "@/features/restaurant/hooks/useStorePage";
import { useAndroidHardwareBack } from "@/hooks/useAndroidHardwareBack";
import { useLocale } from "@/hooks/useLocale";
import i18n from "@/lib/i18n";
import { selectIdsByKey, selectIsEmptiedByBlock, useDishMediaEntriesStore } from "@/stores/useDishMediaEntriesStore";

/**
 * #2194 店が選んで並べた動画を、全画面で続けて見る。
 *
 * 描くのは投稿のフィードと同じ部品（`restaurant/[restaurantId]/feed.tsx`）。違うのは «並びを決めたのが店» なこと。
 */
export default function RestaurantVideosScreen() {
	const insets = useSafeAreaInsets();
	const { locale } = useLocale();
	const { restaurantId, initialIndex } = useLocalSearchParams<{ restaurantId: string; initialIndex?: string }>();
	const api = useStorePageApi();
	const { data, isLoading } = useLoad(restaurantId, (signal) => api.videos(restaurantId, signal));
	const leave = useLeave({ pathname: "/[locale]/restaurant/[restaurantId]", params: { locale, restaurantId } });
	useAndroidHardwareBack(leave);

	const entriesKey = `storeVideos:${restaurantId}`;
	const { ids } = useDishMediaEntriesStore(selectIdsByKey(entriesKey, "dish_media"), shallow);
	// #2403 理由は、投稿のフィードと同じ
	useLeaveWhenAllBlocked(useDishMediaEntriesStore(selectIsEmptiedByBlock(entriesKey)));
	useEffect(() => {
		if (!data) return;
		const { upsertDishMediaEntries, updateMediaIdsByKeyAsync } = useDishMediaEntriesStore.getState();
		upsertDishMediaEntries(data);
		const next = data.map(({ dish_media }) => String(dish_media.id));
		void updateMediaIdsByKeyAsync(entriesKey, Promise.resolve(next), (_, fetched) => fetched);
	}, [data, entriesKey]);
	useEffect(() => () => useDishMediaEntriesStore.getState().clearByKey(entriesKey), [entriesKey]);

	return (
		<View style={styles.screen} testID="restaurant-videos-screen">
			<View style={[styles.close, { top: insets.top }]}>
				<TouchableOpacity
					style={styles.closeButton}
					onPress={leave}
					accessibilityRole="button"
					accessibilityLabel={i18n.t("Common.close")}
					testID="restaurant-videos-close">
					<X size={24} color={FixedColors.onMedia} />
				</TouchableOpacity>
			</View>
			{ids.length > 0 ? (
				<FeedDishMediaViewer initialIndex={Math.max(Number(initialIndex) || 0, 0)} entriesKey={entriesKey} />
			) : (
				<View style={styles.center}>
					{isLoading || (data && data.length > 0) ? (
						<LoadingIndicator size="large" />
					) : (
						<Text style={styles.empty}>{i18n.t("Common.errors.notFound")}</Text>
					)}
				</View>
			)}
		</View>
	);
}

// 全画面の黒地と白いアイコンは、テーマで変えない固定の色
const styles = StyleSheet.create({
	screen: { flex: 1, backgroundColor: FixedColors.mediaBackground },
	close: { position: "absolute", right: 0, zIndex: 10 },
	closeButton: { padding: 12 },
	center: { flex: 1, alignItems: "center", justifyContent: "center" },
	empty: { fontSize: 16, color: FixedColors.onMedia },
});
