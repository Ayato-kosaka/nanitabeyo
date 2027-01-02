import type { PublicCoupon } from "@shared/contracts/coupons";
import type { PublicNews } from "@shared/contracts/menus";
import { Image } from "expo-image";
import { ChevronRight, Play } from "lucide-react-native";
import React, { useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { labelWithPr, PrBadge } from "@/components/PrBadge";
import { FixedColors, type Palette } from "@/constants/Palette";
import { useAppTheme, useThemedStyles } from "@/contexts/ThemeProvider";
import { CouponCard } from "@/features/booking/components/Coupons";
import { MenuItemRow } from "@/features/restaurant/components/MenuItemRow";
import { RestaurantSection } from "@/features/restaurant/components/RestaurantSection";
import type { StoreVideo } from "@/features/restaurant/hooks/useStorePage";
import { countItems, highlightsOf, type PublicMenus } from "@/features/restaurant/lib/menuView";
import { localeTextProps } from "@/features/restaurant/lib/writingDirection";
import { useLocale } from "@/hooks/useLocale";
import i18n from "@/lib/i18n";

/** 見出しの右の «すべて見る» */
function SeeAll({ label, onPress, testID }: { label: string; onPress: () => void; testID: string }) {
	const styles = useThemedStyles(createStyles);
	const { colors } = useAppTheme();
	return (
		<Pressable onPress={onPress} accessibilityRole="link" accessibilityLabel={label} style={styles.all} testID={testID}>
			<Text style={styles.allText}>{label}</Text>
			<ChevronRight size={16} color={colors.textSecondary} />
		</Pressable>
	);
}

const HIGHLIGHTS = 4;
export function MenuSection({ menus, onOpen }: { menus: PublicMenus; onOpen: () => void }) {
	const total = countItems(menus);
	if (total === 0) return null;
	return (
		<RestaurantSection
			title={i18n.t("Restaurant.detail.menu.title")}
			action={
				<SeeAll
					label={i18n.t("Restaurant.detail.menu.all", { n: total })}
					onPress={onOpen}
					testID="restaurant-detail-menu-all"
				/>
			}
			testID="restaurant-detail-menu">
			{highlightsOf(menus, HIGHLIGHTS).map((item) => (
				<MenuItemRow key={item.id} item={item} isBrief />
			))}
		</RestaurantSection>
	);
}

/** お知らせは、いちばん新しい 1 件を出し、続きは押して開く */
export function NewsSection({ news }: { news: readonly PublicNews[] }) {
	const styles = useThemedStyles(createStyles);
	const { locale } = useLocale();
	const [isOpen, setIsOpen] = useState(false);
	if (news.length === 0) return null;
	return (
		<RestaurantSection title={i18n.t("Restaurant.detail.news.title")} testID="restaurant-detail-news">
			<View style={styles.newsList}>
				{(isOpen ? news : news.slice(0, 1)).map((item) => (
					<View key={item.id} style={styles.news}>
						<View style={styles.newsText}>
							<Text {...localeTextProps(locale, styles.newsTitle)}>{item.title}</Text>
							{item.body ? (
								<Text {...localeTextProps(locale, styles.newsBody)} numberOfLines={isOpen ? undefined : 3}>
									{item.body}
								</Text>
							) : null}
						</View>
						{item.image ? (
							<Image source={{ uri: item.image.thumbUrl }} style={styles.newsImage} contentFit="cover" alt="" />
						) : null}
					</View>
				))}
			</View>
			{!isOpen && (news.length > 1 || (news[0]!.body?.length ?? 0) > 60) ? (
				<Pressable onPress={() => setIsOpen(true)} accessibilityRole="button" style={styles.more}>
					<Text style={styles.moreText}>{i18n.t("Restaurant.detail.news.more")}</Text>
				</Pressable>
			) : null}
		</RestaurantSection>
	);
}

const FIRST_COUPONS = 2;
/** クーポン。1 枚も無い店には見出しも出さない。使うものは予約の手続きの中で選ぶ */
export function CouponSection({ coupons }: { coupons: readonly PublicCoupon[] }) {
	const styles = useThemedStyles(createStyles);
	const { locale } = useLocale();
	const [isOpen, setIsOpen] = useState(false);
	if (coupons.length === 0) return null;
	return (
		<RestaurantSection title={i18n.t("Booking.coupon.title")} testID="restaurant-detail-coupons">
			<View style={styles.coupons}>
				<Text {...localeTextProps(locale, styles.newsBody)}>{i18n.t("Booking.coupon.how")}</Text>
				{(isOpen ? coupons : coupons.slice(0, FIRST_COUPONS)).map((coupon) => (
					<CouponCard key={coupon.id} coupon={coupon} />
				))}
			</View>
			{!isOpen && coupons.length > FIRST_COUPONS ? (
				<Pressable onPress={() => setIsOpen(true)} accessibilityRole="button" style={styles.more}>
					<Text style={styles.moreText}>{i18n.t("Restaurant.detail.news.more")}</Text>
				</Pressable>
			) : null}
		</RestaurantSection>
	);
}

/** 店が選んだ動画。押すと、その動画から全画面で続けて見られる */
export function VideoSection({
	videos,
	onOpen,
}: {
	videos: readonly StoreVideo[];
	onOpen: (index: number, dishMediaId: string) => void;
}) {
	const styles = useThemedStyles(createStyles);
	if (videos.length === 0) return null;
	return (
		<RestaurantSection title={i18n.t("Restaurant.detail.videos.title")} testID="restaurant-detail-videos">
			<ScrollView
				horizontal
				showsHorizontalScrollIndicator={false}
				style={styles.bleed}
				contentContainerStyle={styles.videos}>
				{videos.map(({ dish_media: media }, index) => (
					<Pressable
						key={media.id}
						onPress={() => onOpen(index, media.id)}
						accessibilityRole="button"
						accessibilityLabel={labelWithPr(
							media.sponsorship,
							i18n.t("Restaurant.detail.videos.play", { index: index + 1, total: videos.length }),
						)}
						style={({ pressed }) => [styles.video, pressed && styles.pressed]}
						testID="restaurant-detail-video">
						{media.thumbnailImageUrl ? (
							<Image
								source={{ uri: media.thumbnailImageUrl }}
								style={StyleSheet.absoluteFill}
								contentFit="cover"
								alt=""
							/>
						) : null}
						<PrBadge sponsorship={media.sponsorship} style={styles.prBadge} />
						{media.media_type === "video" ? (
							<View style={styles.play}>
								<Play size={16} color={FixedColors.onMedia} fill={FixedColors.onMedia} />
							</View>
						) : null}
					</Pressable>
				))}
			</ScrollView>
		</RestaurantSection>
	);
}

const createStyles = (c: Palette) =>
	StyleSheet.create({
		all: { flexDirection: "row", alignItems: "center", gap: 2, minHeight: 44, paddingLeft: 12 },
		allText: { fontSize: 13, fontWeight: "600", color: c.textSecondary },
		coupons: { gap: 10 },
		newsList: { gap: 16 },
		news: { flexDirection: "row", gap: 12 },
		newsText: { flex: 1, gap: 4 },
		newsTitle: { fontSize: 15, lineHeight: 22, fontWeight: "600", color: c.textPrimaryAlt },
		newsBody: { fontSize: 14, lineHeight: 21, color: c.textSecondaryStrong },
		newsImage: { width: 80, height: 80, borderRadius: 10, backgroundColor: c.surfacePlaceholder },
		more: { minHeight: 44, justifyContent: "center", alignSelf: "flex-start" },
		moreText: { fontSize: 13, fontWeight: "600", color: c.textSecondary, textDecorationLine: "underline" },
		bleed: { marginHorizontal: -16 },
		videos: { gap: 8, paddingHorizontal: 16 },
		video: { width: 108, height: 192, borderRadius: 12, overflow: "hidden", backgroundColor: c.surfacePlaceholder },
		pressed: { opacity: 0.7 },
		prBadge: { position: "absolute", top: 8, left: 8 },
		play: {
			position: "absolute",
			left: 8,
			bottom: 8,
			width: 28,
			height: 28,
			borderRadius: 14,
			alignItems: "center",
			justifyContent: "center",
			backgroundColor: "rgba(0,0,0,0.5)",
		},
	});
