import type { GuestDish } from "@shared/domain/dishCards";
import React, { type ReactNode } from "react";
import { StyleSheet, Text, View } from "react-native";
import { ProseText } from "@/components/BalancedText";
import { BottomSheet } from "@/components/BottomSheet";
import { RowDivider } from "@/components/Section";
import type { Palette } from "@/constants/Palette";
import { useThemedStyles } from "@/contexts/ThemeProvider";
import { useBookingFormat } from "@/features/booking/lib/format";
import {
	additionLine,
	allergenNames,
	type PriceLine,
	priceLines,
	servingText,
	sizeLines,
	soldOutText,
} from "@/features/restaurant/lib/dishes";
import { localeTextProps, withWritingDirection } from "@/features/restaurant/lib/writingDirection";
import i18n from "@/lib/i18n";
import { isRtlLocale } from "@/lib/rtlLocales";

const t = (key: string, values?: Record<string, string>) => i18n.t(`Restaurant.detail.dishes.${key}`, values);

/**
 * #2404 店舗が登録した料理の詳しい内容。再生画面の「料理の詳細」と、「価格の一覧」の行から開く。
 *
 * 登録の無い項目は、行ごと表示しない。アレルギーだけは、未確認の場合も店舗への確認を案内する
 * （何も表示しないと、使用していないと読めるため）。
 */
export function DishDetailSheet({ dish, onClose }: { dish: GuestDish; onClose: () => void }) {
	const styles = useThemedStyles(createStyles);
	const format = useBookingFormat();
	const { price, options, allergens } = dish;
	const { locale } = i18n;
	const money = (amount: number) => format.money(amount, price.currency);

	const prices = priceLines(price, format);
	const soldOut = soldOutText(dish);
	const serving = servingText(dish, format);
	const facts = [
		dish.takeoutPrice !== null
			? { label: t("takeout"), lines: [{ slot: null, amount: money(dish.takeoutPrice) }] }
			: null,
		dish.deliveryPrice !== null
			? { label: t("delivery"), lines: [{ slot: null, amount: money(dish.deliveryPrice) }] }
			: null,
		serving ? { label: t("serving"), lines: [{ slot: null, amount: serving }] } : null,
		dish.listedUntil
			? {
					label: t("period"),
					lines: [{ slot: null, amount: i18n.t("Booking.coupon.until", { date: format.date(dish.listedUntil) }) }],
				}
			: null,
	].filter((fact) => fact !== null);
	const sizes = options.filter(({ kind }) => kind === "size");
	const additions = options.filter(({ kind }) => kind === "addition");
	const isAllergenUnknown =
		allergens.status === "unchecked" ||
		(allergens.status === "listed" && allergens.contains.length + allergens.mayContain.length === 0);
	const allergenLines = [
		allergens.contains.length > 0
			? i18n.t("Restaurant.detail.menu.contains", { list: allergenNames(allergens.contains) })
			: null,
		allergens.mayContain.length > 0
			? i18n.t("Restaurant.detail.menu.mayContain", { list: allergenNames(allergens.mayContain) })
			: null,
		allergens.status === "none" ? i18n.t("Restaurant.detail.menu.noAllergens") : null,
		isAllergenUnknown ? i18n.t("Restaurant.detail.menu.allergenNote") : null,
	].filter((line) => line !== null);
	const hasAmount =
		prices.length > 0 || dish.takeoutPrice !== null || dish.deliveryPrice !== null || options.length > 0;

	return (
		<BottomSheet title={dish.name} onClose={onClose} testID="restaurant-dish-detail-sheet">
			<View {...withWritingDirection(isRtlLocale(locale) ? "rtl" : "ltr")}>
				<View style={styles.block}>
					{prices.length > 0 ? (
						<View style={styles.prices}>
							{prices.map(({ slot, amount }) => (
								<Text key={slot ?? "all"} {...localeTextProps(locale, styles.slot)}>
									{slot ? `${slot} ` : null}
									<Text style={styles.price}>{amount}</Text>
								</Text>
							))}
						</View>
					) : null}
					{price.note || prices.length === 0 ? (
						<ProseText {...localeTextProps(locale, prices.length > 0 ? styles.note : styles.strong)}>
							{price.note ?? i18n.t("Restaurant.detail.menu.askPrice")}
						</ProseText>
					) : null}
					{soldOut ? (
						<Text {...localeTextProps(locale, styles.strong)} testID="restaurant-dish-detail-sold-out">
							{soldOut}
						</Text>
					) : null}
					{dish.description ? (
						<ProseText {...localeTextProps(locale, styles.description)}>{dish.description}</ProseText>
					) : null}
				</View>
				<Rows rows={facts} testID="restaurant-dish-detail-facts" />
				<Rows
					title={t("sizes")}
					rows={sizes.map((size) => ({ label: size.name, lines: sizeLines(size, dish, format) }))}
					testID="restaurant-dish-detail-sizes"
				/>
				<Rows
					title={t("additions")}
					rows={additions.map((addition) => ({ label: addition.name, lines: [additionLine(addition, dish, format)] }))}
					testID="restaurant-dish-detail-additions"
				/>
				<View style={[styles.block, styles.notes]}>
					<View testID="restaurant-dish-detail-allergens">
						{allergenLines.map((line) => (
							<ProseText key={line} {...localeTextProps(locale, styles.allergen)}>
								{line}
							</ProseText>
						))}
					</View>
					{hasAmount ? (
						<Text {...localeTextProps(locale, styles.note)}>{i18n.t("Restaurant.detail.menu.taxIncluded")}</Text>
					) : null}
				</View>
			</View>
		</BottomSheet>
	);
}

/** 項目名と値の行。1 件も無い場合は、見出しも表示しない */
function Rows({
	title,
	rows,
	testID,
}: {
	title?: string;
	rows: readonly { label: string; lines: readonly PriceLine[] }[];
	testID: string;
}): ReactNode {
	const styles = useThemedStyles(createStyles);
	if (rows.length === 0) return null;
	return (
		<View style={styles.rows} testID={testID}>
			{title ? (
				<Text {...localeTextProps(i18n.locale, styles.heading)} accessibilityRole="header">
					{title}
				</Text>
			) : null}
			{rows.map(({ label, lines }, index) => (
				<React.Fragment key={`${index}-${label}`}>
					{index > 0 ? <RowDivider /> : null}
					<View style={styles.row} accessible>
						<Text {...localeTextProps(i18n.locale, styles.label)}>{label}</Text>
						<View style={styles.values}>
							{lines.map(({ slot, amount }) => (
								<Text key={slot ?? "all"} style={styles.value}>
									{slot ? `${slot} ${amount}` : amount}
								</Text>
							))}
						</View>
					</View>
				</React.Fragment>
			))}
		</View>
	);
}

const createStyles = (c: Palette) =>
	StyleSheet.create({
		block: { gap: 6, paddingHorizontal: 16, paddingBottom: 12 },
		prices: { flexDirection: "row", flexWrap: "wrap", alignItems: "baseline", columnGap: 16 },
		slot: { fontSize: 14, lineHeight: 26, color: c.textSecondaryStrong },
		price: { fontSize: 18, fontWeight: "700", color: c.textPrimaryAlt },
		strong: { fontSize: 14, lineHeight: 21, fontWeight: "600", color: c.textPrimaryAlt },
		description: { fontSize: 14, lineHeight: 22, color: c.textPrimaryAlt },
		note: { fontSize: 12, lineHeight: 18, color: c.textSecondary },
		rows: { paddingBottom: 12 },
		heading: {
			paddingHorizontal: 16,
			paddingBottom: 2,
			fontSize: 14,
			lineHeight: 20,
			fontWeight: "700",
			color: c.textPrimaryAlt,
		},
		row: {
			flexDirection: "row",
			alignItems: "center",
			gap: 16,
			minHeight: 44,
			paddingHorizontal: 16,
			paddingVertical: 8,
		},
		label: { flex: 1, fontSize: 14, lineHeight: 20, color: c.textSecondaryStrong },
		values: { flexShrink: 1, maxWidth: "60%", alignItems: "flex-end" },
		value: { fontSize: 14, lineHeight: 20, fontWeight: "500", textAlign: "right", color: c.textPrimaryAlt },
		notes: { gap: 8, paddingBottom: 0 },
		allergen: { fontSize: 14, lineHeight: 21, color: c.textPrimaryAlt },
	});
