import type { DishCardSummary, RestaurantDishes } from "@shared/contracts/dishes";
import type { DishFilter, GuestDish, MediaOrigin } from "@shared/domain/dishCards";
import { LinearGradient } from "expo-linear-gradient";
import { Images, Play, Star } from "lucide-react-native";
import React, { type ReactElement } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { BalancedText, ProseText } from "@/components/BalancedText";
import { ImageCard } from "@/components/ImageCardGrid";
import { RowDivider } from "@/components/Section";
import { mediaTextShadow } from "@/constants/Elevation";
import { FixedColors, type Palette } from "@/constants/Palette";
import { useThemedStyles } from "@/contexts/ThemeProvider";
import { useBookingFormat } from "@/features/booking/lib/format";
import { type PriceLine, priceLines, shortNote } from "@/features/restaurant/lib/dishes";
import { localeTextProps } from "@/features/restaurant/lib/writingDirection";
import { useHaptics } from "@/hooks/useHaptics";
import i18n from "@/lib/i18n";

const t = (key: string, values?: Record<string, string | number>) => i18n.t(`Restaurant.detail.dishes.${key}`, values);

/** 見出しと品数。品数は絞り込む前の合計で、絞り込んでも変わらない */
export function DishesHeading({ count }: { count: number | null }) {
	const themed = useThemedStyles(createStyles);
	return (
		<View style={styles.heading}>
			<Text {...localeTextProps(i18n.locale, themed.heading)} accessibilityRole="header">
				{t("title")}
			</Text>
			{count ? (
				<Text style={themed.count} testID="restaurant-dishes-count">
					{t("count", { n: count })}
				</Text>
			) : null}
		</View>
	);
}

/** ランチ・ディナー・飲み物の絞り込み。選択肢は API が返したものだけを並べる */
export function DishFilters({
	filters,
	selected,
	onSelect,
}: {
	filters: readonly DishFilter[];
	/** null は「すべて」 */
	selected: DishFilter | null;
	onSelect: (filter: DishFilter | null) => void;
}) {
	const themed = useThemedStyles(createStyles);
	const { selectionChanged } = useHaptics();
	return (
		<ScrollView
			horizontal
			showsHorizontalScrollIndicator={false}
			contentContainerStyle={styles.filters}
			accessibilityRole="radiogroup">
			{[null, ...filters].map((filter) => {
				const isSelected = filter === selected;
				return (
					<Pressable
						key={filter ?? "all"}
						onPress={() => {
							selectionChanged();
							onSelect(filter);
						}}
						// 見た目の高さ 32 に対し、押せる範囲を 44 にする
						hitSlop={{ top: 6, bottom: 6 }}
						accessibilityRole="radio"
						aria-checked={isSelected}
						testID={`restaurant-dishes-filter-${filter ?? "all"}`}
						style={[themed.filter, isSelected && themed.filterSelected]}>
						<Text style={[themed.filterText, isSelected && themed.filterTextSelected]}>
							{t(`filter.${filter ?? "all"}`)}
						</Text>
					</Pressable>
				);
			})}
		</ScrollView>
	);
}

/**
 * 一覧の 1 枚（料理 1 品、または同じ種類の投稿のまとまり）。
 *
 * 【設計】文字は下端の 1 か所にまとめ、その範囲だけを暗くする。登録した料理には価格、登録していない種類には評価を示し、
 * 1 枚に両方を示さない。評価が無い種類と、金額も条件も無い料理では、行そのものを出さない。
 */
export function DishTile({ card, onPress }: { card: DishCardSummary; onPress: () => void }) {
	const format = useBookingFormat();
	const { name, price, rating, cover, mediaCount, isSoldOut } = card;
	const lines = price ? priceLines(price, format) : [];
	const origin = originText(cover.origin);
	const count = mediaCount > 1 ? t("mediaCount", { n: mediaCount }) : null;
	const soldOut = isSoldOut ? t("soldOut") : null;
	const facts = factsOf(card, lines);
	// 価格も評価も無い料理でも、点数は示す
	if (facts.length === 0 && count) facts.push(null);
	// 昼と夜の価格を 2 行で示す料理では、価格の横に点数が入らない。出所と同じ行に置く
	const isCountAbove = facts.length > 1;
	const countView = count ? (
		<View style={styles.mediaCount}>
			<Images size={isCountAbove ? 11 : 12} color={FixedColors.onMedia} />
			<Text style={isCountAbove ? styles.small : styles.mediaCountText}>{mediaCount}</Text>
		</View>
	) : null;
	return (
		<ImageCard
			item={{
				id: card.id,
				imageUrl: cover.thumbnailUrl ?? "",
				title: [
					name,
					origin,
					soldOut,
					...lines.map(({ slot, amount }) => [slot, amount].filter(Boolean).join(" ")),
					price?.note,
					rating ? i18n.t("Stars.accessibility.rating", { rating: rating.average }) : null,
					count,
				]
					.filter(Boolean)
					.join(" "),
			}}
			onPress={onPress}
			testID="restaurant-review-tile">
			{soldOut ? (
				<View style={styles.soldOut} testID="restaurant-dish-sold-out">
					<Text style={styles.soldOutText}>{soldOut}</Text>
				</View>
			) : null}
			{cover.isVideo ? (
				<View style={styles.play} testID="restaurant-dish-video">
					<Play size={13} color={FixedColors.onMedia} fill={FixedColors.onMedia} />
				</View>
			) : null}
			<LinearGradient
				colors={["rgba(0,0,0,0)", "rgba(0,0,0,0.52)", "rgba(0,0,0,0.6)"]}
				locations={[0, 0.32, 1]}
				style={styles.caption}
				pointerEvents="none">
				{origin || (isCountAbove && countView) ? (
					<View style={styles.top}>
						{origin ? (
							<View
								style={[styles.origin, cover.origin === "added" && styles.originAdded]}
								testID={`restaurant-dish-origin-${cover.origin}`}>
								<Text style={[styles.originText, cover.origin === "added" && styles.originTextAdded]} numberOfLines={1}>
									{origin}
								</Text>
							</View>
						) : null}
						{isCountAbove ? countView : null}
					</View>
				) : null}
				<BalancedText {...localeTextProps(i18n.locale, styles.name)} numberOfLines={2}>
					{name}
				</BalancedText>
				{facts.map((fact, index) => (
					<View key={index} style={styles.factRow}>
						{fact}
						{isCountAbove ? null : countView}
					</View>
				))}
				{lines.length > 0 && price?.note ? (
					<BalancedText {...localeTextProps(i18n.locale, styles.small)} numberOfLines={2}>
						{shortNote(price.note)}
					</BalancedText>
				) : null}
			</LinearGradient>
		</ImageCard>
	);
}

/** 料理名の下に置く行。価格（昼と夜で異なる場合は 2 行）、金額が無い場合の文、評価のいずれか */
function factsOf({ price, rating }: DishCardSummary, lines: readonly PriceLine[]): (ReactElement | null)[] {
	if (lines.length > 0)
		return lines.map(({ slot, amount }) =>
			slot === null ? (
				<Text style={styles.amount}>{amount}</Text>
			) : (
				// 行に収まらない金額は、途中で切らずに次の行へ送る
				<Text {...localeTextProps(i18n.locale, [styles.small, styles.shrink])}>
					{`${slot} `}
					<Text style={styles.strong}>{amount}</Text>
				</Text>
			),
		);
	if (price?.note)
		return [
			<ProseText {...localeTextProps(i18n.locale, [styles.small, styles.strong, styles.shrink])} numberOfLines={2}>
				{price.note}
			</ProseText>,
		];
	if (rating)
		return [
			<View style={styles.rating} testID="restaurant-dish-rating">
				<Star size={12} color={FixedColors.ratingActive} fill={FixedColors.ratingActive} />
				<Text style={styles.amount}>{rating.average}</Text>
			</View>,
		];
	return [];
}

/** 表紙の出所。お客様の投稿には何も付けない */
const originText = (origin: MediaOrigin): string | null => (origin === "guest" ? null : t(`origin.${origin}`));

/** 写真の無い料理。見出しごとに、料理名・アレルギー・価格を行で示す */
export function PriceList({ sections }: { sections: RestaurantDishes["priceList"] }) {
	const themed = useThemedStyles(createStyles);
	if (sections.length === 0) return null;
	return (
		<View style={styles.priceList} testID="restaurant-price-list">
			<Text {...localeTextProps(i18n.locale, [themed.heading, styles.priceListTitle])} accessibilityRole="header">
				{t("priceList")}
			</Text>
			{sections.map(({ id, name, dishes }) => (
				<View key={id ?? "none"} style={styles.section}>
					{name ? (
						<Text {...localeTextProps(i18n.locale, themed.section)} accessibilityRole="header">
							{name}
						</Text>
					) : null}
					{dishes.map((dish, index) => (
						<React.Fragment key={dish.id}>
							{index > 0 ? <RowDivider /> : null}
							<PriceRow dish={dish} />
						</React.Fragment>
					))}
				</View>
			))}
			<ProseText {...localeTextProps(i18n.locale, [themed.rowNote, styles.priceNote])}>
				{[i18n.t("Restaurant.detail.menu.taxIncluded"), i18n.t("Restaurant.detail.menu.allergenNote")].join(
					/^(ja|zh)/.test(i18n.locale) ? "" : " ",
				)}
			</ProseText>
		</View>
	);
}

function PriceRow({ dish: { name, price, isSoldOut, allergens } }: { dish: GuestDish }) {
	const themed = useThemedStyles(createStyles);
	const format = useBookingFormat();
	const lines = priceLines(price, format);
	const contains = allergens.status === "listed" ? allergens.contains : [];
	return (
		<View style={styles.row} testID="restaurant-price-row">
			<View style={styles.rowText}>
				<Text {...localeTextProps(i18n.locale, [themed.rowName, isSoldOut && themed.faded])}>{name}</Text>
				{contains.length > 0 ? (
					<Text {...localeTextProps(i18n.locale, themed.rowNote)}>
						{i18n.t("Restaurant.detail.menu.contains", {
							list: contains
								.map((code) => i18n.t(`Restaurant.detail.menu.allergens.${code}`, { defaultValue: code }))
								.join(i18n.t("Booking.listSeparator")),
						})}
					</Text>
				) : null}
			</View>
			<View style={styles.rowPrice}>
				{lines.map(({ slot, amount }) => (
					<Text key={slot ?? "all"} style={[themed.rowNote, styles.end]}>
						{slot ? `${slot} ` : null}
						<Text style={[themed.rowAmount, isSoldOut && themed.faded]}>{amount}</Text>
					</Text>
				))}
				{price.note ? <Text style={[themed.rowNote, styles.end]}>{price.note}</Text> : null}
				{lines.length === 0 && !price.note ? (
					<Text style={[themed.rowNote, styles.end]}>{i18n.t("Restaurant.detail.menu.askPrice")}</Text>
				) : null}
				{isSoldOut ? <Text style={[themed.rowSoldOut, styles.end]}>{t("soldOut")}</Text> : null}
			</View>
		</View>
	);
}

// 写真の上に重ねる文字は、テーマで変えない固定の色とする
const onMedia = { color: FixedColors.onMedia, ...mediaTextShadow };
const styles = StyleSheet.create({
	heading: {
		flexDirection: "row",
		alignItems: "baseline",
		gap: 8,
		paddingHorizontal: 16,
		paddingBottom: 8,
	},
	filters: { gap: 8, paddingHorizontal: 16, paddingBottom: 10 },
	soldOut: {
		...StyleSheet.absoluteFillObject,
		alignItems: "center",
		justifyContent: "center",
		padding: 8,
		backgroundColor: "rgba(0, 0, 0, 0.45)",
	},
	soldOutText: { ...onMedia, fontSize: 13, lineHeight: 18, fontWeight: "700", textAlign: "center" },
	play: {
		position: "absolute",
		top: 7,
		right: 7,
		width: 28,
		height: 28,
		borderRadius: 14,
		// 三角形は、中央に置くと左へ寄って見える
		paddingStart: 2,
		alignItems: "center",
		justifyContent: "center",
		backgroundColor: "rgba(0, 0, 0, 0.5)",
	},
	caption: {
		position: "absolute",
		bottom: 0,
		left: 0,
		right: 0,
		paddingTop: 22,
		paddingBottom: 8,
		paddingHorizontal: 8,
	},
	top: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 3, marginBottom: 4 },
	origin: {
		maxWidth: "100%",
		height: 18,
		paddingHorizontal: 5,
		borderRadius: 4,
		backgroundColor: FixedColors.storeFill,
	},
	originAdded: { backgroundColor: FixedColors.onMedia },
	originText: { fontSize: 10.5, lineHeight: 18, fontWeight: "700", color: FixedColors.onMedia },
	originTextAdded: { color: FixedColors.storeAddedText },
	name: { ...onMedia, fontSize: 12, lineHeight: 16, fontWeight: "600" },
	// 価格と点数が横に並ばない幅では、点数を次の行へ送る
	factRow: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 3 },
	amount: { ...onMedia, fontSize: 13, lineHeight: 18, fontWeight: "600" },
	small: { ...onMedia, fontSize: 11, lineHeight: 15 },
	strong: { fontWeight: "600" },
	shrink: { flexShrink: 1 },
	rating: { flexDirection: "row", alignItems: "center", gap: 3 },
	mediaCount: { flexDirection: "row", alignItems: "center", gap: 2, marginStart: "auto" },
	mediaCountText: { ...onMedia, fontSize: 12, lineHeight: 18, fontWeight: "500" },
	priceList: { paddingTop: 20 },
	priceListTitle: { paddingHorizontal: 16 },
	section: { paddingTop: 12 },
	priceNote: { paddingHorizontal: 16, paddingTop: 8 },
	row: {
		flexDirection: "row",
		alignItems: "center",
		gap: 16,
		minHeight: 48,
		paddingHorizontal: 16,
		paddingVertical: 10,
	},
	rowText: { flex: 1, gap: 2 },
	rowPrice: { flexShrink: 1, maxWidth: "50%", alignItems: "flex-end" },
	end: { textAlign: "right" },
});

const createStyles = (c: Palette) =>
	StyleSheet.create({
		heading: { fontSize: 17, lineHeight: 24, fontWeight: "700", color: c.textPrimaryAlt },
		count: { fontSize: 13, lineHeight: 18, color: c.textSecondary },
		filter: {
			height: 32,
			justifyContent: "center",
			paddingHorizontal: 14,
			borderRadius: 16,
			backgroundColor: c.surfaceSubtle,
		},
		filterSelected: { backgroundColor: c.brandTintAlt },
		filterText: { fontSize: 13, lineHeight: 18, color: c.textSecondaryStrong },
		filterTextSelected: { fontWeight: "700", color: c.onBrandTintAlt },
		section: { paddingHorizontal: 16, fontSize: 14, lineHeight: 20, fontWeight: "700", color: c.textPrimaryAlt },
		faded: { color: c.textSecondary },
		rowName: { fontSize: 14, lineHeight: 20, color: c.textPrimaryAlt },
		rowNote: { fontSize: 12, lineHeight: 18, color: c.textSecondary },
		rowAmount: { fontSize: 14, lineHeight: 20, fontWeight: "600", color: c.textPrimaryAlt },
		rowSoldOut: { fontSize: 12, lineHeight: 18, fontWeight: "700", color: c.textSecondaryStrong },
	});
