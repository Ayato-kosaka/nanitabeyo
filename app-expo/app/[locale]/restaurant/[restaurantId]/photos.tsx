import type { PublicPhoto } from "@shared/contracts/menus";
import { Image } from "expo-image";
import { useLocalSearchParams } from "expo-router";
import React, { useMemo } from "react";
import { FlatList, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { EmptyState } from "@/components/EmptyState";
import { ScreenHeader } from "@/components/ScreenHeader";
import { SkeletonShimmer } from "@/components/SkeletonShimmer";
import type { Palette } from "@/constants/Palette";
import { useThemedStyles } from "@/contexts/ThemeProvider";
import { useLeave } from "@/features/booking/hooks/useLeave";
import { useLoad } from "@/features/booking/hooks/useLoad";
import { useStorePageApi } from "@/features/restaurant/hooks/useStorePage";
import { useAndroidHardwareBack } from "@/hooks/useAndroidHardwareBack";
import { useContentWidth } from "@/hooks/useContentWidth";
import { useLocale } from "@/hooks/useLocale";
import i18n from "@/lib/i18n";

const CAPTION = 44;
const MAX_WIDTH = 720;
/** 縦長の写真が 1 枚で画面を占めないように、縦横比の下限を持つ */
const ratioOf = ({ width, height }: PublicPhoto) => (width && height ? Math.max(width / height, 0.8) : 4 / 3);

/** #2194 店が公開した写真の全部。1 枚ずつ横いっぱいに並べ、縦に流して見る */
export default function RestaurantPhotosScreen() {
	const styles = useThemedStyles(createStyles);
	const insets = useSafeAreaInsets();
	const { locale } = useLocale();
	const width = Math.min(useContentWidth(), MAX_WIDTH);
	const { restaurantId, initialIndex } = useLocalSearchParams<{ restaurantId: string; initialIndex?: string }>();
	const api = useStorePageApi();
	const { data, error, isLoading, reload } = useLoad(restaurantId, (signal) => api.photos(restaurantId, signal));
	const leave = useLeave({ pathname: "/[locale]/restaurant/[restaurantId]", params: { locale, restaurantId } });
	useAndroidHardwareBack(leave);

	const photos = useMemo(() => (data ? [data.cover, ...data.photos].filter((photo) => photo !== null) : []), [data]);
	const heights = photos.map((photo) => Math.round(width / ratioOf(photo)) + CAPTION);
	const first = Math.min(Math.max(Number(initialIndex) || 0, 0), Math.max(photos.length - 1, 0));
	return (
		<View style={styles.screen}>
			<ScreenHeader
				title={i18n.t("Restaurant.detail.photos.title")}
				onPressBack={leave}
				testID="restaurant-photos-screen"
			/>
			{photos.length > 0 ? (
				<FlatList
					data={photos}
					keyExtractor={({ id }) => id}
					initialScrollIndex={first}
					getItemLayout={(_, index) => ({
						length: heights[index]!,
						offset: heights.slice(0, index).reduce((sum, height) => sum + height, 0),
						index,
					})}
					contentContainerStyle={{ width, alignSelf: "center", paddingBottom: insets.bottom + 32 }}
					testID="restaurant-photos-list"
					renderItem={({ item, index }) => (
						<View style={{ height: heights[index] }}>
							<Image
								source={{ uri: item.image.mediumUrl }}
								style={[styles.photo, { height: heights[index]! - CAPTION }]}
								contentFit="cover"
								contentPosition={{ left: `${item.image.focal.x}%`, top: `${item.image.focal.y}%` }}
								cachePolicy="memory-disk"
								recyclingKey={item.id}
								accessibilityLabel={
									item.caption ?? i18n.t("Restaurant.detail.photos.item", { index: index + 1, total: photos.length })
								}
							/>
							<Text style={styles.caption} numberOfLines={2}>
								{item.caption ?? ""}
							</Text>
						</View>
					)}
				/>
			) : isLoading ? (
				<View style={styles.loading} accessibilityLabel={i18n.t("Booking.loading")}>
					<SkeletonShimmer width={width} height={Math.round((width * 3) / 4)} borderRadius={0} />
					<SkeletonShimmer width={width} height={Math.round((width * 3) / 4)} borderRadius={0} />
				</View>
			) : (
				<View style={styles.center}>
					<EmptyState
						variant="plain"
						message={i18n.t("Restaurant.detail.photos.empty")}
						error={error ? i18n.t("Restaurant.detail.photos.failed") : null}
						onRetry={reload}
						testID="restaurant-photos-empty"
					/>
				</View>
			)}
		</View>
	);
}

const createStyles = (c: Palette) =>
	StyleSheet.create({
		screen: { flex: 1, backgroundColor: c.surface },
		photo: { width: "100%", backgroundColor: c.surfacePlaceholder },
		caption: {
			height: CAPTION,
			paddingHorizontal: 16,
			paddingVertical: 4,
			fontSize: 13,
			lineHeight: 18,
			color: c.textSecondary,
		},
		loading: { alignItems: "center", gap: CAPTION },
		center: { flex: 1, justifyContent: "center", padding: 16 },
	});
