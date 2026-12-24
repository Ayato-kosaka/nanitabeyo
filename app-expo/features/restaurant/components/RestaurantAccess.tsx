import React, { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { Copy, MapPin, Navigation } from "lucide-react-native";
import { MapsEmbedView } from "@/features/maps/components/MapsEmbedView";
import { RestaurantActionButton } from "@/features/restaurant/components/RestaurantActionButton";
import { RestaurantSection } from "@/features/restaurant/components/RestaurantSection";
import { localeTextProps } from "@/features/restaurant/lib/writingDirection";
import type { Palette } from "@/constants/Palette";
import { useAppTheme, useThemedStyles } from "@/contexts/ThemeProvider";
import i18n from "@/lib/i18n";

const MAP_HEIGHT = 200;

type Props = {
	restaurantName: string;
	address: string | null;
	/** `undefined` は読み込み中（場所だけ取る）、`null` は出せない（欄ごと出さない） */
	mapUrl: string | null | undefined;
	onCopyAddress: () => void;
	onOpenMap: () => void;
	/** 下の主ボタンが «経路を見る» のときは渡さない（同じ操作を 2 つ並べない） */
	onOpenDirections?: () => void;
};

/** #2194 住所と、常に見えている地図 */
export function RestaurantAccess({
	restaurantName,
	address,
	mapUrl,
	onCopyAddress,
	onOpenMap,
	onOpenDirections,
}: Props) {
	const styles = useThemedStyles(createStyles);
	const { colors } = useAppTheme();
	// 埋め込みが «発行はできたが開けない» ことがある（鍵の失効・WebView の無い端末）
	const [failedUrl, setFailedUrl] = useState<string | null>(null);
	const isMapVisible = mapUrl !== null && mapUrl !== failedUrl;

	return (
		<RestaurantSection title={i18n.t("Restaurant.detail.access.title")} testID="restaurant-detail-access">
			{address ? (
				<View style={styles.addressRow}>
					<Text {...localeTextProps(i18n.locale, styles.address)} selectable testID="restaurant-detail-address">
						{address}
					</Text>
					<Pressable
						style={({ pressed }) => [styles.copy, pressed && styles.pressed]}
						onPress={onCopyAddress}
						accessibilityRole="button"
						accessibilityLabel={i18n.t("Restaurant.detail.access.copy")}
						testID="restaurant-detail-copy-address-button">
						<Copy size={16} color={colors.textSecondaryStrong} />
					</Pressable>
				</View>
			) : null}

			{isMapVisible ? (
				<View style={styles.map}>
					{mapUrl ? (
						<>
							{/* 指で動かすと、ページのスクロールが地図に取られる。ここでは見るだけにし、押したら大きい地図を開く */}
							<View
								style={StyleSheet.absoluteFill}
								pointerEvents="none"
								aria-hidden
								importantForAccessibility="no-hide-descendants">
								<MapsEmbedView
									url={mapUrl}
									fallback={null}
									onFallback={() => setFailedUrl(mapUrl)}
									testID="restaurant-detail-map-embed"
								/>
							</View>
							<Pressable
								style={StyleSheet.absoluteFill}
								onPress={onOpenMap}
								accessibilityRole="button"
								accessibilityLabel={i18n.t("Restaurant.detail.access.openMap", { name: restaurantName })}
								testID="restaurant-detail-map"
							/>
						</>
					) : null}
				</View>
			) : null}

			<View style={styles.actions}>
				{onOpenDirections ? (
					<RestaurantActionButton
						label={i18n.t("Restaurant.detail.access.directions")}
						icon={Navigation}
						onPress={onOpenDirections}
						accessibilityRole="link"
						testID="restaurant-detail-directions-button"
					/>
				) : null}
				<RestaurantActionButton
					label={i18n.t("Restaurant.detail.openInGoogleMaps")}
					icon={MapPin}
					onPress={onOpenMap}
					testID="restaurant-detail-google-maps-button"
				/>
			</View>
		</RestaurantSection>
	);
}

const createStyles = (c: Palette) =>
	StyleSheet.create({
		addressRow: { flexDirection: "row", alignItems: "center", gap: 8, marginBottom: 12 },
		address: { flex: 1, fontSize: 14, lineHeight: 21, color: c.textPrimaryAlt },
		copy: {
			width: 44,
			height: 44,
			alignItems: "center",
			justifyContent: "center",
			borderRadius: 12,
			backgroundColor: c.surfaceSubtle,
		},
		pressed: { opacity: 0.7 },
		map: {
			height: MAP_HEIGHT,
			borderRadius: 12,
			overflow: "hidden",
			backgroundColor: c.surfaceSubtle,
			marginBottom: 12,
		},
		actions: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
	});
