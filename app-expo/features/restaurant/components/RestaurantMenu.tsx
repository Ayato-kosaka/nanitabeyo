import type { PublicMenus } from "@shared/contracts/menus";
import type { MenuKind, PublicMenuItem } from "@shared/domain/menu";
import React from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { ImageCard } from "@/components/ImageCardGrid";
import { thumbnailTextShadow } from "@/constants/mediaStyles";
import { FixedColors, type Palette } from "@/constants/Palette";
import { useThemedStyles } from "@/contexts/ThemeProvider";
import { useBookingFormat } from "@/features/booking/lib/format";
import type { RestaurantListRow } from "@/features/map/components/tabs/RestaurantReviewsTab";
import { menuPriceText, photosOf, picturedOf } from "@/features/restaurant/lib/menuView";
import { localeTextProps } from "@/features/restaurant/lib/writingDirection";
import { SelectableChip } from "@/features/search/components/SelectableChip";
import { BalancedText, ProseText } from "@/components/BalancedText";
import i18n from "@/lib/i18n";

const COLUMNS = 3;

/**
 * #2235 「メニュー」のタブに並べる行。
 *
 * 【設計】料理の写真を主役にする。写真のある品目を「みんなの投稿」と同じ 3 列の格子で先に並べ、
 * 写真の無い品目は、区分の見出しを付けた文字の行として続ける。
 */
export function menuRows({
	menus,
	menuId,
	onMenu,
	onItem,
}: {
	menus: PublicMenus;
	/** 表示中のメニュー（ランチ・飲み物など）。null のときは先頭 */
	menuId: string | null;
	onMenu: (id: string) => void;
	onItem: (item: PublicMenuItem) => void;
}): RestaurantListRow[] {
	const filled = menus.menus.filter(({ sections }) => sections.some(({ items }) => items.length > 0));
	const menu = filled.find(({ id }) => id === menuId) ?? filled[0];
	if (!menu) return [];
	const rows: RestaurantListRow[] = [];
	if (filled.length > 1) {
		rows.push({
			key: "menus",
			element: <MenuChips menus={filled} menuId={menu.id} onMenu={onMenu} />,
		});
	}
	const items = menu.sections.flatMap((section) => section.items);
	const pictured = picturedOf(menu);
	for (let start = 0; start < pictured.length; start += COLUMNS) {
		const line = pictured.slice(start, start + COLUMNS);
		rows.push({
			key: `photos-${line[0]!.id}`,
			element: (
				<View style={styles.photoRow}>
					{line.map((item) => (
						<MenuTile key={item.id} item={item} onPress={() => onItem(item)} />
					))}
				</View>
			),
		});
	}
	for (const [index, section] of menu.sections.entries()) {
		const rest = section.items.filter((item) => photosOf(item).length === 0);
		if (rest.length === 0) continue;
		if (section.name)
			rows.push({ key: `section-${section.id ?? index}`, element: <SectionTitle name={section.name} /> });
		for (const item of rest)
			rows.push({ key: `item-${item.id}`, element: <MenuLine item={item} onPress={() => onItem(item)} /> });
	}
	rows.push({ key: "note", element: <MenuNote until={menu.validUntil} items={items} /> });
	return rows;
}

const menuName = ({ name, kind }: { name: string; kind: MenuKind }): string =>
	name || i18n.t(`Restaurant.detail.menu.kind.${kind}`);

function MenuChips({
	menus,
	menuId,
	onMenu,
}: {
	menus: PublicMenus["menus"];
	menuId: string;
	onMenu: (id: string) => void;
}) {
	return (
		<ScrollView
			horizontal
			showsHorizontalScrollIndicator={false}
			style={styles.chipRow}
			contentContainerStyle={styles.chips}
			accessibilityRole="radiogroup">
			{menus.map((menu) => (
				<SelectableChip
					key={menu.id}
					role="radio"
					label={menuName(menu)}
					selected={menu.id === menuId}
					onPress={() => onMenu(menu.id)}
				/>
			))}
		</ScrollView>
	);
}

function MenuTile({ item, onPress }: { item: PublicMenuItem; onPress: () => void }) {
	const format = useBookingFormat();
	const soldOut = item.isSoldOut ? i18n.t("Restaurant.detail.menu.soldOut") : null;
	const price = menuPriceText(item, format);
	return (
		<ImageCard
			item={{ id: item.id, imageUrl: photosOf(item)[0]!.thumbnailUrl, title: `${item.name} ${soldOut ?? price}` }}
			onPress={onPress}
			testID="restaurant-menu-tile">
			{soldOut ? (
				<View style={styles.soldOut}>
					<Text style={styles.soldOutText}>{soldOut}</Text>
				</View>
			) : null}
			<View style={styles.overlay}>
				<BalancedText {...localeTextProps(i18n.locale, styles.tileName)} numberOfLines={2}>
					{item.name}
				</BalancedText>
				<Text {...localeTextProps(i18n.locale, styles.tilePrice)} numberOfLines={1}>
					{price}
				</Text>
			</View>
		</ImageCard>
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
	// 上の余白は、選択中のチェック（枠の外へ 6 はみ出す）が切れないため。タブの線から 16、格子まで 12 になる
	chipRow: { marginTop: -2 },
	chips: { gap: 10, paddingHorizontal: 16, paddingTop: 6, paddingBottom: 6 },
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
	overlay: { position: "absolute", bottom: 8, left: 8, right: 8, gap: 2 },
	tileName: {
		fontSize: 12,
		lineHeight: 16,
		fontWeight: "600",
		color: FixedColors.onMedia,
		...thumbnailTextShadow,
	},
	tilePrice: {
		fontSize: 12,
		lineHeight: 16,
		color: FixedColors.onMedia,
		...thumbnailTextShadow,
	},
	note: { paddingHorizontal: 16, paddingTop: 16, gap: 2 },
});

const createStyles = (c: Palette) =>
	StyleSheet.create({
		section: {
			paddingHorizontal: 16,
			paddingTop: 24,
			paddingBottom: 4,
			fontSize: 15,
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
