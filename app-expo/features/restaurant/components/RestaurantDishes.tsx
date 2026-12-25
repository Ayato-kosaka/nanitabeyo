import type { PublicMenus } from "@shared/contracts/menus";
import type { PublicMenuItem } from "@shared/domain/menu";
import { LinearGradient } from "expo-linear-gradient";
import { BadgeCheck, Play, Star } from "lucide-react-native";
import React from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { BalancedText, ProseText } from "@/components/BalancedText";
import { ImageCard } from "@/components/ImageCardGrid";
import { labelWithPr, PrBadge } from "@/components/PrBadge";
import { thumbnailTextShadow } from "@/constants/mediaStyles";
import { FixedColors, type Palette } from "@/constants/Palette";
import { useThemedStyles } from "@/contexts/ThemeProvider";
import { useBookingFormat } from "@/features/booking/lib/format";
import type { RestaurantListRow } from "@/features/map/components/tabs/RestaurantReviewsTab";
import { resolveDishCategoryLabel } from "@/features/myDishes/dishCategoryLabel";
import {
	type DishCard,
	dishesOf,
	filledMenus,
	type MenuDish,
	menuPriceText,
	menuTitle,
	type PostedDish,
} from "@/features/restaurant/lib/dishes";
import { localeTextProps } from "@/features/restaurant/lib/writingDirection";
import { SelectableChip } from "@/features/search/components/SelectableChip";
import i18n from "@/lib/i18n";
import type { NormalizedDishMediaEntry } from "@/stores/useDishMediaEntriesStore";

const COLUMNS = 3;

/**
 * #2235 「この店舗の料理」の行。料理の写真を 3 列に並べ、写真の無い品目は「価格の一覧」として後に続ける。
 * 並べ方の規則は `lib/dishes.ts`。料理が 1 件も無いときは空を返す（空・失敗・読み込み中の表示は、一覧の側が持つ）。
 */
export function dishRows({
	menus,
	posts,
	hasMorePosts,
	menuId,
	onMenu,
	onItem,
	onPosts,
}: {
	menus: PublicMenus | null;
	/** 利用者の投稿 */
	posts: readonly NormalizedDishMediaEntry[];
	/** 続きの投稿がある。件数がまだ決まらないため、表示しない */
	hasMorePosts: boolean;
	/** 絞り込んでいるメニュー（ランチ・飲み物など）。null はすべて */
	menuId: string | null;
	onMenu: (id: string | null) => void;
	onItem: (item: PublicMenuItem) => void;
	onPosts: (dish: PostedDish) => void;
}): RestaurantListRow[] {
	const { cards, priceList } = dishesOf(menus, posts, menuId);
	if (cards.length === 0 && priceList.length === 0) return [];
	const listed = priceList.flatMap(({ items }) => items);
	const filters = filledMenus(menus);
	const rows: RestaurantListRow[] = [
		{
			key: "dishes-title",
			element: (
				<DishesTitle
					text={i18n.t("Restaurant.detail.dishes.title")}
					count={menuId === null && hasMorePosts ? null : cards.length + listed.length}
					isAboveFilter={filters.length > 1}
				/>
			),
		},
	];
	if (filters.length > 1)
		rows.push({
			key: "menus",
			element: (
				<MenuFilter
					filters={[
						{ id: null, label: i18n.t("Restaurant.detail.dishes.all") },
						...filters.map((menu) => ({ id: menu.id, label: menuTitle(menu) })),
					]}
					menuId={menuId}
					onMenu={onMenu}
				/>
			),
		});
	for (let start = 0; start < cards.length; start += COLUMNS) {
		const line = cards.slice(start, start + COLUMNS);
		rows.push({
			key: `cards-${line[0]!.kind}-${line[0]!.id}`,
			element: (
				<View style={styles.photoRow}>
					{line.map((card) => (
						<DishTile key={`${card.kind}-${card.id}`} card={card} onItem={onItem} onPosts={onPosts} />
					))}
				</View>
			),
		});
	}
	if (listed.length > 0 && cards.length > 0)
		rows.push({
			key: "price-list",
			element: <DishesTitle text={i18n.t("Restaurant.detail.dishes.priceList")} count={null} />,
		});
	for (const { key, title, items } of priceList) {
		if (title) rows.push({ key: `section-${key}`, element: <SectionTitle name={title} /> });
		for (const item of items)
			rows.push({ key: `item-${item.id}`, element: <MenuLine item={item} onPress={() => onItem(item)} /> });
	}
	const shown = [...cards.flatMap((card) => (card.kind === "menu" ? [card.item] : [])), ...listed];
	const until = filters.find(({ id }) => id === menuId)?.validUntil ?? null;
	if (shown.length > 0) rows.push({ key: "note", element: <MenuNote until={until} items={shown} /> });
	return rows;
}

function DishesTitle({
	text,
	count,
	isAboveFilter = false,
}: {
	text: string;
	count: number | null;
	isAboveFilter?: boolean;
}) {
	const themed = useThemedStyles(createStyles);
	return (
		<View style={[styles.title, isAboveFilter && styles.titleAboveFilter]}>
			<Text {...localeTextProps(i18n.locale, themed.title)} accessibilityRole="header">
				{text}
			</Text>
			{count === null ? null : (
				<Text style={themed.count} testID="restaurant-dishes-count">
					{i18n.t("Restaurant.detail.dishes.count", { n: count })}
				</Text>
			)}
		</View>
	);
}

function MenuFilter({
	filters,
	menuId,
	onMenu,
}: {
	filters: readonly { id: string | null; label: string }[];
	menuId: string | null;
	onMenu: (id: string | null) => void;
}) {
	const themed = useThemedStyles(createStyles);
	return (
		<ScrollView
			horizontal
			showsHorizontalScrollIndicator={false}
			style={themed.chipRow}
			contentContainerStyle={styles.chips}
			accessibilityRole="radiogroup">
			{filters.map(({ id, label }) => (
				<SelectableChip
					key={id ?? "all"}
					role="radio"
					label={label}
					selected={id === menuId}
					onPress={() => onMenu(id)}
					testID={`restaurant-dishes-filter-${id ?? "all"}`}
				/>
			))}
		</ScrollView>
	);
}

function DishTile({
	card,
	onItem,
	onPosts,
}: {
	card: DishCard;
	onItem: (item: PublicMenuItem) => void;
	onPosts: (dish: PostedDish) => void;
}) {
	return card.kind === "menu" ? (
		<MenuTile dish={card} onPress={() => onItem(card.item)} />
	) : (
		<PostedTile dish={card} onPress={() => onPosts(card)} />
	);
}

/** 料理名の上に「公式」、下に価格 */
function MenuTile({ dish: { item, photos }, onPress }: { dish: MenuDish; onPress: () => void }) {
	const format = useBookingFormat();
	const official = i18n.t("Restaurant.detail.dishes.official");
	const soldOut = item.isSoldOut ? i18n.t("Restaurant.detail.menu.soldOut") : null;
	const price = menuPriceText(item, format);
	return (
		<ImageCard
			item={{
				id: item.id,
				imageUrl: photos[0]!.thumbnailUrl,
				title: [official, item.name, soldOut ?? price].join(" "),
			}}
			onPress={onPress}
			testID="restaurant-menu-tile">
			{soldOut ? (
				<View style={styles.soldOut}>
					<Text style={styles.soldOutText}>{soldOut}</Text>
				</View>
			) : null}
			<TileCaption
				badge={
					<View style={styles.official} testID="restaurant-official-badge">
						<BadgeCheck size={11} color={FixedColors.onMedia} strokeWidth={2.5} />
						<Text style={styles.officialText}>{official}</Text>
					</View>
				}
				name={item.name}
				count={photos.length}>
				<Text {...localeTextProps(i18n.locale, [styles.tileNote, styles.shrink])} numberOfLines={1}>
					{price}
				</Text>
			</TileCaption>
		</ImageCard>
	);
}

/** 料理の種類の名称と、口コミの評価。押すと、その料理の投稿だけを全画面で表示する */
function PostedTile({ dish: { cover, count }, onPress }: { dish: PostedDish; onPress: () => void }) {
	const { dish, dish_media: media } = cover;
	const name = resolveDishCategoryLabel(dish.categoryLabels, i18n.locale);
	const isVideo = media.media_type === "video";
	return (
		<ImageCard
			item={{
				id: media.id,
				imageUrl: media.thumbnailImageUrl ?? "",
				title: labelWithPr(media.sponsorship, name ?? i18n.t("ImageCardGrid.openItemDetails")),
			}}
			onPress={onPress}
			testID="restaurant-review-tile">
			{isVideo ? (
				<View style={styles.play} testID="restaurant-video-icon">
					<Play size={13} color={FixedColors.onMedia} fill={FixedColors.onMedia} />
				</View>
			) : null}
			<TileCaption badge={<PrBadge sponsorship={media.sponsorship} />} name={name} count={count}>
				{/* 口コミが 0 件の料理には、評価を表示しない（`DishRating` と同じ規則） */}
				{dish.reviewCount > 0 ? (
					<View style={styles.rating} testID="restaurant-review-card-rating">
						<Star size={11} color="gold" fill="gold" />
						<Text style={styles.tileNote}>
							{dish.averageRating} ({dish.reviewCount})
						</Text>
					</View>
				) : null}
			</TileCaption>
		</ImageCard>
	);
}

/** 写真の下端に重ねる文字。3 列のどのカードでも、料理名と下の行の位置をそろえる */
function TileCaption({
	badge,
	name,
	count,
	children,
}: {
	badge: React.ReactNode;
	name: string | null | undefined;
	/** 写真・動画の数。2 件以上のときだけ表示する */
	count: number;
	children: React.ReactNode;
}) {
	return (
		<LinearGradient colors={["rgba(0,0,0,0)", "rgba(0,0,0,0.6)"]} style={styles.caption} pointerEvents="none">
			{badge}
			<BalancedText {...localeTextProps(i18n.locale, styles.tileName)} numberOfLines={2}>
				{name}
			</BalancedText>
			<View style={styles.captionRow}>
				{children}
				{count > 1 ? (
					<Text style={[styles.tileNote, styles.mediaCount]}>
						{i18n.t("Restaurant.detail.dishes.mediaCount", { n: count })}
					</Text>
				) : null}
			</View>
		</LinearGradient>
	);
}

function SectionTitle({ name }: { name: string }) {
	const themed = useThemedStyles(createStyles);
	return (
		<Text {...localeTextProps(i18n.locale, themed.section)} accessibilityRole="header">
			{name}
		</Text>
	);
}

function MenuLine({ item, onPress }: { item: PublicMenuItem; onPress: () => void }) {
	const themed = useThemedStyles(createStyles);
	const format = useBookingFormat();
	return (
		<Pressable
			style={({ pressed }) => [themed.line, pressed && themed.pressed]}
			onPress={onPress}
			accessibilityRole="button"
			testID="restaurant-menu-line">
			<View style={themed.lineText}>
				<BalancedText {...localeTextProps(i18n.locale, [themed.name, item.isSoldOut && themed.faded])}>
					{item.name}
				</BalancedText>
				{item.description ? (
					<ProseText {...localeTextProps(i18n.locale, themed.description)} numberOfLines={2}>
						{item.description}
					</ProseText>
				) : null}
			</View>
			<Text style={[themed.price, item.isSoldOut && themed.faded]}>
				{item.isSoldOut ? i18n.t("Restaurant.detail.menu.soldOut") : menuPriceText(item, format)}
			</Text>
		</Pressable>
	);
}

function MenuNote({ until, items }: { until: string | null; items: readonly PublicMenuItem[] }) {
	const themed = useThemedStyles(createStyles);
	const format = useBookingFormat();
	const lines = [
		until ? i18n.t("Restaurant.detail.menu.until", { date: format.date(until) }) : null,
		items.some(({ price }) => price !== null) ? i18n.t("Restaurant.detail.menu.taxIncluded") : null,
		items.some(({ allergens }) => allergens.status === "unchecked")
			? i18n.t("Restaurant.detail.menu.allergenNote")
			: null,
	].filter((line) => line !== null);
	if (lines.length === 0) return null;
	return (
		<View style={styles.note}>
			{lines.map((line) => (
				<ProseText key={line} {...localeTextProps(i18n.locale, themed.noteText)}>
					{line}
				</ProseText>
			))}
		</View>
	);
}

// 写真の上に重ねる文字は、テーマで変えない固定の色（「みんなの投稿」の格子と同じ）
const styles = StyleSheet.create({
	title: {
		flexDirection: "row",
		alignItems: "baseline",
		gap: 8,
		paddingHorizontal: 16,
		paddingTop: 20,
		paddingBottom: 10,
	},
	titleAboveFilter: { paddingBottom: 0 },
	chips: { gap: 10, paddingHorizontal: 16, paddingVertical: 10 },
	photoRow: { flexDirection: "row", gap: 1, paddingHorizontal: 16 },
	soldOut: {
		...StyleSheet.absoluteFillObject,
		alignItems: "center",
		justifyContent: "center",
		padding: 8,
		backgroundColor: "rgba(0, 0, 0, 0.45)",
	},
	soldOutText: {
		fontSize: 12,
		lineHeight: 16,
		fontWeight: "700",
		textAlign: "center",
		color: FixedColors.onMedia,
		...thumbnailTextShadow,
	},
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
		paddingTop: 28,
		paddingBottom: 7,
		paddingHorizontal: 8,
		gap: 2,
	},
	captionRow: { flexDirection: "row", alignItems: "center", gap: 4, minHeight: 16 },
	official: {
		alignSelf: "flex-start",
		flexDirection: "row",
		alignItems: "center",
		gap: 3,
		height: 18,
		paddingHorizontal: 5,
		borderRadius: 4,
		backgroundColor: FixedColors.officialFill,
	},
	officialText: { fontSize: 11, lineHeight: 14, fontWeight: "700", color: FixedColors.onMedia },
	tileName: {
		fontSize: 12,
		lineHeight: 16,
		fontWeight: "600",
		color: FixedColors.onMedia,
		...thumbnailTextShadow,
	},
	rating: { flexDirection: "row", alignItems: "center", gap: 3, flexShrink: 1 },
	tileNote: {
		fontSize: 11,
		lineHeight: 16,
		fontWeight: "500",
		color: FixedColors.onMedia,
		...thumbnailTextShadow,
	},
	shrink: { flexShrink: 1 },
	mediaCount: { marginStart: "auto", flexShrink: 0 },
	note: { paddingHorizontal: 16, paddingTop: 16, gap: 2 },
});

const createStyles = (c: Palette) =>
	StyleSheet.create({
		// スクロールすると画面の上端に固定され、写真の上に重なる
		chipRow: { backgroundColor: c.surface },
		title: { fontSize: 17, lineHeight: 24, fontWeight: "700", color: c.textPrimaryAlt },
		count: { fontSize: 13, lineHeight: 18, color: c.textSecondary },
		section: {
			paddingHorizontal: 16,
			paddingTop: 12,
			paddingBottom: 4,
			fontSize: 14,
			fontWeight: "700",
			color: c.textPrimaryAlt,
		},
		line: {
			flexDirection: "row",
			alignItems: "center",
			gap: 16,
			minHeight: 52,
			marginHorizontal: 16,
			paddingVertical: 12,
			borderBottomWidth: 1,
			borderBottomColor: c.divider,
		},
		lineText: { flex: 1, gap: 2 },
		pressed: { opacity: 0.6 },
		faded: { color: c.textSecondary },
		name: { fontSize: 14, lineHeight: 20, fontWeight: "600", color: c.textPrimaryAlt },
		description: { fontSize: 12, lineHeight: 18, color: c.textSecondary },
		price: { fontSize: 14, color: c.textPrimaryAlt },
		noteText: { fontSize: 12, lineHeight: 18, color: c.textSecondary },
	});
