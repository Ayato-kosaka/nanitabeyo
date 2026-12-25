import type { PublicMenuItem } from "@shared/domain/menu";
import { Image } from "expo-image";
import React, { useState } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import { ProseText } from "@/components/BalancedText";
import { BottomSheet } from "@/components/BottomSheet";
import { FixedColors, type Palette } from "@/constants/Palette";
import { useThemedStyles } from "@/contexts/ThemeProvider";
import { useBookingFormat } from "@/features/booking/lib/format";
import { menuPriceText, photosOf } from "@/features/restaurant/lib/menuView";
import { localeTextProps } from "@/features/restaurant/lib/writingDirection";
import { useContentWidth } from "@/hooks/useContentWidth";
import i18n from "@/lib/i18n";

/** 登録できる 29 品目すべてに訳がある（locales のテストで固定）。一覧に無い値は、落とさずそのまま表示する */
const allergenText = (code: string): string =>
	i18n.t(`Restaurant.detail.menu.allergens.${code}`, { defaultValue: code });

/** #2235 メニューの 1 品目。料理の写真を大きく見せ、その下に価格・説明・アレルギーを置く */
export function MenuItemSheet({ item, onClose }: { item: PublicMenuItem; onClose: () => void }) {
	const styles = useThemedStyles(createStyles);
	const format = useBookingFormat();
	const width = useContentWidth();
	const photos = photosOf(item);
	const [shown, setShown] = useState(0);
	const height = Math.round(width * 1.1);
	const { allergens } = item;
	const list = (values: readonly string[]) => values.map(allergenText).join(i18n.t("Booking.listSeparator"));
	const facts = [
		item.serveFromMinute !== null && item.serveUntilMinute !== null
			? `${format.clock(item.serveFromMinute)} – ${format.clock(item.serveUntilMinute)}`
			: null,
		allergens.status === "listed" && allergens.contains.length > 0
			? i18n.t("Restaurant.detail.menu.contains", { list: list(allergens.contains) })
			: null,
		allergens.mayContain.length > 0
			? i18n.t("Restaurant.detail.menu.mayContain", { list: list(allergens.mayContain) })
			: null,
		allergens.status === "unchecked" ? i18n.t("Restaurant.detail.menu.allergenNote") : null,
	].filter((line) => line !== null);
	return (
		<BottomSheet title={item.name} onClose={onClose} testID="restaurant-menu-item-sheet">
			{photos.length > 0 ? (
				<View>
					<ScrollView
						horizontal
						pagingEnabled
						scrollEnabled={photos.length > 1}
						showsHorizontalScrollIndicator={false}
						scrollEventThrottle={32}
						onScroll={({ nativeEvent }) => setShown(Math.round(Math.abs(nativeEvent.contentOffset.x) / width))}>
						{photos.map((photo) => (
							<Image
								key={photo.id}
								source={{ uri: photo.imageUrl }}
								style={[styles.photo, { width, height }]}
								contentFit="cover"
								cachePolicy="memory-disk"
								alt={item.name}
							/>
						))}
					</ScrollView>
					{photos.length > 1 ? (
						<View style={styles.dots} pointerEvents="none">
							{photos.map((photo, index) => (
								<View key={photo.id} style={[styles.dot, index === shown && styles.dotShown]} />
							))}
						</View>
					) : null}
				</View>
			) : null}
			<View style={styles.text}>
				<Text {...localeTextProps(i18n.locale, styles.price)}>
					{item.isSoldOut ? i18n.t("Restaurant.detail.menu.soldOut") : menuPriceText(item, format)}
				</Text>
				{item.description ? (
					<ProseText {...localeTextProps(i18n.locale, styles.description)}>{item.description}</ProseText>
				) : null}
				{item.options.map((option) => (
					<View key={`${option.kind}-${option.name}`} style={styles.option}>
						<Text {...localeTextProps(i18n.locale, styles.optionName)}>{option.name}</Text>
						<Text style={styles.optionName}>
							{option.priceDelta >= 0 ? "+" : "−"}
							{format.money(Math.abs(option.priceDelta), item.currency)}
						</Text>
					</View>
				))}
				{facts.map((line) => (
					<ProseText key={line} {...localeTextProps(i18n.locale, styles.note)}>
						{line}
					</ProseText>
				))}
			</View>
		</BottomSheet>
	);
}

const createStyles = (c: Palette) =>
	StyleSheet.create({
		photo: { backgroundColor: c.surfacePlaceholder },
		dots: {
			position: "absolute",
			bottom: 12,
			left: 0,
			right: 0,
			flexDirection: "row",
			justifyContent: "center",
			gap: 6,
		},
		dot: { width: 6, height: 6, borderRadius: 3, backgroundColor: "rgba(255, 255, 255, 0.5)" },
		dotShown: { backgroundColor: FixedColors.onMedia },
		text: { paddingHorizontal: 16, paddingTop: 16, gap: 8 },
		price: { fontSize: 18, lineHeight: 26, fontWeight: "700", color: c.textPrimaryAlt },
		description: { fontSize: 14, lineHeight: 22, color: c.textSecondaryStrong },
		option: {
			flexDirection: "row",
			justifyContent: "space-between",
			gap: 12,
			paddingVertical: 8,
			borderBottomWidth: 1,
			borderBottomColor: c.divider,
		},
		optionName: { flexShrink: 1, fontSize: 14, lineHeight: 20, color: c.textPrimaryAlt },
		note: { fontSize: 12, lineHeight: 18, color: c.textSecondary },
	});
