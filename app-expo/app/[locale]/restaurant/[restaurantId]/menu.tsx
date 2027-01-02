import { useLocalSearchParams } from "expo-router";
import React, { useState } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { EmptyState } from "@/components/EmptyState";
import { ScreenHeader } from "@/components/ScreenHeader";
import { SkeletonShimmer } from "@/components/SkeletonShimmer";
import type { Palette } from "@/constants/Palette";
import { useThemedStyles } from "@/contexts/ThemeProvider";
import { Chip } from "@/features/booking/components/parts";
import { useLeave } from "@/features/booking/hooks/useLeave";
import { useLoad } from "@/features/booking/hooks/useLoad";
import { useBookingFormat } from "@/features/booking/lib/format";
import { MenuItemRow } from "@/features/restaurant/components/MenuItemRow";
import { useStorePageApi } from "@/features/restaurant/hooks/useStorePage";
import type { MenuKind, PublicMenu } from "@/features/restaurant/lib/menuView";
import { useAndroidHardwareBack } from "@/hooks/useAndroidHardwareBack";
import { useLocale } from "@/hooks/useLocale";
import i18n from "@/lib/i18n";

/** #2194 店が公開しているメニューの全部。«ランチ» «飲み物» などは上のボタンで切り替える */
export default function RestaurantMenuScreen() {
	const styles = useThemedStyles(createStyles);
	const insets = useSafeAreaInsets();
	const { locale } = useLocale();
	const { restaurantId } = useLocalSearchParams<{ restaurantId: string }>();
	const api = useStorePageApi();
	const { data, error, isLoading, reload } = useLoad(restaurantId, (signal) => api.menus(restaurantId, signal));
	const [chosenId, setChosenId] = useState<string | null>(null);
	const leave = useLeave({ pathname: "/[locale]/restaurant/[restaurantId]", params: { locale, restaurantId } });
	useAndroidHardwareBack(leave);

	const menus = data?.menus ?? [];
	const chosen = menus.find(({ id }) => id === chosenId) ?? menus[0];
	return (
		<View style={styles.screen}>
			<ScreenHeader
				title={i18n.t("Restaurant.detail.menu.title")}
				onPressBack={leave}
				testID="restaurant-menu-screen"
			/>
			{menus.length > 1 ? (
				<View>
					<ScrollView
						horizontal
						showsHorizontalScrollIndicator={false}
						contentContainerStyle={styles.tabs}
						accessibilityRole="radiogroup">
						{menus.map((menu) => (
							<Chip
								key={menu.id}
								role="radio"
								label={nameOf(menu)}
								isSelected={menu.id === chosen?.id}
								onPress={() => setChosenId(menu.id)}
							/>
						))}
					</ScrollView>
				</View>
			) : null}
			{chosen ? (
				<ScrollView
					key={chosen.id}
					contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + 32 }]}
					testID="restaurant-menu-list">
					<MenuBody menu={chosen} />
				</ScrollView>
			) : isLoading ? (
				<View style={styles.content} accessibilityLabel={i18n.t("Booking.loading")}>
					{[0, 1, 2, 3, 4].map((key) => (
						<View key={key} style={styles.skeleton}>
							<View style={styles.skeletonText}>
								<SkeletonShimmer width="60%" height={18} borderRadius={6} />
								<SkeletonShimmer width="30%" height={16} borderRadius={6} />
							</View>
							<SkeletonShimmer width={80} height={80} borderRadius={10} />
						</View>
					))}
				</View>
			) : (
				<View style={styles.center}>
					<EmptyState
						variant="plain"
						message={i18n.t("Restaurant.detail.menu.empty")}
						error={error ? i18n.t("Restaurant.detail.menu.failed") : null}
						onRetry={reload}
						testID="restaurant-menu-empty"
					/>
				</View>
			)}
		</View>
	);
}

const nameOf = ({ name, kind }: { name: string; kind: MenuKind }): string =>
	name || i18n.t(`Restaurant.detail.menu.kind.${kind}`);

function MenuBody({ menu }: { menu: PublicMenu }) {
	const styles = useThemedStyles(createStyles);
	const format = useBookingFormat();
	const items = menu.sections.flatMap((section) => section.items);
	const hasPrice = items.some(({ price }) => price !== null);
	const isAllergenUnchecked = items.some(({ allergens }) => allergens.status === "unchecked");
	return (
		<>
			{menu.description ? <Text style={styles.note}>{menu.description}</Text> : null}
			{menu.validUntil ? (
				<Text style={styles.note}>
					{i18n.t("Restaurant.detail.menu.until", { date: format.date(menu.validUntil) })}
				</Text>
			) : null}
			{menu.sections.map((section, index) => (
				<View key={section.id ?? index}>
					{section.name ? (
						<Text style={styles.section} accessibilityRole="header">
							{section.name}
						</Text>
					) : null}
					{section.items.map((item) => (
						<MenuItemRow key={item.id} item={item} />
					))}
				</View>
			))}
			{hasPrice ? <Text style={styles.note}>{i18n.t("Restaurant.detail.menu.taxIncluded")}</Text> : null}
			{isAllergenUnchecked ? <Text style={styles.note}>{i18n.t("Restaurant.detail.menu.allergenNote")}</Text> : null}
		</>
	);
}

const createStyles = (c: Palette) =>
	StyleSheet.create({
		screen: { flex: 1, backgroundColor: c.surface },
		tabs: { gap: 8, paddingHorizontal: 16, paddingVertical: 12 },
		content: { width: "100%", maxWidth: 640, alignSelf: "center", paddingHorizontal: 16, paddingTop: 8, gap: 8 },
		section: { paddingTop: 16, paddingBottom: 4, fontSize: 16, fontWeight: "700", color: c.textPrimaryAlt },
		note: { fontSize: 13, lineHeight: 20, color: c.textSecondary },
		center: { flex: 1, justifyContent: "center", padding: 16 },
		skeleton: { flexDirection: "row", gap: 12, paddingVertical: 12 },
		skeletonText: { flex: 1, gap: 8 },
	});
