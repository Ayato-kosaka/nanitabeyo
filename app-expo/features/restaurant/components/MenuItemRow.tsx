import { ALLERGENS } from "@shared/domain/guestBooking";
import type { PublicMenuItem } from "@shared/domain/menu";
import { Image } from "expo-image";
import React from "react";
import { StyleSheet, Text, View } from "react-native";
import type { Palette } from "@/constants/Palette";
import { useThemedStyles } from "@/contexts/ThemeProvider";
import { useBookingFormat, type BookingFormat } from "@/features/booking/lib/format";
import { localeTextProps } from "@/features/restaurant/lib/writingDirection";
import { useLocale } from "@/hooks/useLocale";
import i18n from "@/lib/i18n";

const ALLERGEN_NAMES = Object.entries(ALLERGENS);
const allergenText = (value: string): string => {
	const known = ALLERGEN_NAMES.find(([key, text]) => key === value || text === value);
	return known ? i18n.t(`Booking.wish.${known[0]}`) : value;
};
const priceText = (item: PublicMenuItem, format: BookingFormat): string =>
	item.price !== null
		? format.money(item.price, item.currency)
		: (item.priceNote ?? i18n.t("Restaurant.detail.menu.askPrice"));

/** メニューの 1 品。`isBrief` は店のページ用（アレルギーと追加は «すべて見る» の先で） */
export function MenuItemRow({ item, isBrief = false }: { item: PublicMenuItem; isBrief?: boolean }) {
	const styles = useThemedStyles(createStyles);
	const { locale } = useLocale();
	const format = useBookingFormat();
	const { allergens } = item;
	const list = (values: readonly string[]) => values.map(allergenText).join(i18n.t("Booking.listSeparator"));
	const hours =
		item.serveFromMinute !== null && item.serveUntilMinute !== null
			? `${format.clock(item.serveFromMinute)} – ${format.clock(item.serveUntilMinute)}`
			: null;
	return (
		<View style={styles.row}>
			<View style={[styles.text, item.isSoldOut && styles.soldOut]}>
				<Text {...localeTextProps(locale, styles.name)} numberOfLines={isBrief ? 2 : undefined}>
					{item.name}
				</Text>
				{item.description ? (
					<Text {...localeTextProps(locale, styles.note)} numberOfLines={isBrief ? 2 : undefined}>
						{item.description}
					</Text>
				) : null}
				<Text {...localeTextProps(locale, styles.price)}>
					{item.isSoldOut ? i18n.t("Restaurant.detail.menu.soldOut") : priceText(item, format)}
					{!item.isSoldOut && item.price !== null && item.priceNote ? `  ${item.priceNote}` : ""}
				</Text>
				{!isBrief ? (
					<>
						{hours ? <Text style={styles.note}>{hours}</Text> : null}
						{item.options.map((option) => (
							<Text key={`${option.kind}-${option.name}`} style={styles.note}>
								{option.name} {option.priceDelta >= 0 ? "+" : "−"}
								{format.money(Math.abs(option.priceDelta), item.currency)}
							</Text>
						))}
						{allergens.status === "listed" && allergens.contains.length > 0 ? (
							<Text style={styles.note}>
								{i18n.t("Restaurant.detail.menu.contains", { list: list(allergens.contains) })}
							</Text>
						) : null}
						{allergens.mayContain.length > 0 ? (
							<Text style={styles.note}>
								{i18n.t("Restaurant.detail.menu.mayContain", { list: list(allergens.mayContain) })}
							</Text>
						) : null}
					</>
				) : null}
			</View>
			{item.image ? (
				<Image
					source={{ uri: item.image.thumbUrl }}
					style={[styles.image, item.isSoldOut && styles.soldOut]}
					contentFit="cover"
					contentPosition={{ left: `${item.image.focal.x}%`, top: `${item.image.focal.y}%` }}
					cachePolicy="memory-disk"
					recyclingKey={item.id}
					alt=""
				/>
			) : null}
		</View>
	);
}

const createStyles = (c: Palette) =>
	StyleSheet.create({
		row: { flexDirection: "row", alignItems: "flex-start", gap: 12, paddingVertical: 12 },
		text: { flex: 1, gap: 2 },
		soldOut: { opacity: 0.55 },
		name: { fontSize: 15, lineHeight: 22, fontWeight: "600", color: c.textPrimaryAlt },
		note: { fontSize: 13, lineHeight: 19, color: c.textSecondary },
		price: { fontSize: 14, lineHeight: 21, color: c.textPrimaryAlt },
		image: { width: 80, height: 80, borderRadius: 10, backgroundColor: c.surfacePlaceholder },
	});
