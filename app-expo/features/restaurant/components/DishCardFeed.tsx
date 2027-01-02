import type { GuestDish } from "@shared/domain/dishCards";
import { RotateCw, Store, type LucideIcon } from "lucide-react-native";
import React, { useCallback, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useSafeAreaFrame } from "react-native-safe-area-context";
import { shallow } from "zustand/shallow";
import { ProseText } from "@/components/BalancedText";
import { DishPriceBand } from "@/components/DishPriceBand";
import { ForwardIcon } from "@/components/ForwardIcon";
import { LoadingIndicator } from "@/components/LoadingIndicator";
import { mediaTextShadow } from "@/constants/Elevation";
import { FixedColors } from "@/constants/Palette";
import { useBookingFormat } from "@/features/booking/lib/format";
import { isNotFound, loadProblem } from "@/features/booking/lib/problem";
import DishMediaFeed from "@/features/dishMedia/components/DishMediaFeed";
import { useLeaveWhenAllBlocked } from "@/features/dishMedia/hooks/useLeaveWhenAllBlocked";
import { resolveDishCategoryLabel } from "@/features/myDishes/dishCategoryLabel";
import { DishDetailSheet } from "@/features/restaurant/components/DishDetailSheet";
import { OriginLabel } from "@/features/restaurant/components/OriginLabel";
import { type MediaFacts, useDishCardMedia } from "@/features/restaurant/hooks/useDishCardMedia";
import { priceLines } from "@/features/restaurant/lib/dishes";
import { localeTextProps, withWritingDirection } from "@/features/restaurant/lib/writingDirection";
import { useHaptics } from "@/hooks/useHaptics";
import { useLogger } from "@/hooks/useLogger";
import i18n from "@/lib/i18n";
import { isRtlLocale } from "@/lib/rtlLocales";
import {
	type NormalizedDishMediaEntry,
	selectIdsByKey,
	selectIsEmptiedByBlock,
	useDishMediaEntriesStore,
} from "@/stores/useDishMediaEntriesStore";

const t = (key: string) => i18n.t(`Restaurant.detail.dishes.${key}`);

/** #2404 店舗詳細の料理を押して開く再生画面の中身。その料理の写真・動画・投稿を、上下のスワイプで順に表示する */
export function DishCardFeed({
	restaurantId,
	cardId,
	onLeave,
}: {
	restaurantId: string;
	cardId: string;
	onLeave: () => void;
}) {
	const frame = useSafeAreaFrame();
	const { lightImpact } = useHaptics();
	const { logFrontendEvent } = useLogger();
	const { entriesKey, dish, factsById, error, isLoading, reload, loadMore } = useDishCardMedia(restaurantId, cardId);
	const { ids } = useDishMediaEntriesStore(selectIdsByKey(entriesKey, "dish_media"), shallow);
	// #2403 1 件も残らないと DishMediaFeed を描かないため、前の画面へ戻る処理をここでも行う
	useLeaveWhenAllBlocked(useDishMediaEntriesStore(selectIsEmptiedByBlock(entriesKey)));

	const [isDetailOpen, setIsDetailOpen] = useState(false);
	const openDetail = useCallback(() => {
		lightImpact();
		logFrontendEvent({
			event_name: "restaurant_detail_action",
			error_level: "log",
			payload: { restaurant_id: restaurantId, action: "dish_detail" },
		});
		setIsDetailOpen(true);
	}, [lightImpact, logFrontendEvent, restaurantId]);

	const renderHeader = useCallback(
		(entry: NormalizedDishMediaEntry) => (
			<Header entry={entry} facts={factsById[entry.dish_media.id]} dish={dish} onOpenDetail={openDetail} />
		),
		[factsById, dish, openDetail],
	);

	if (isLoading)
		return (
			<View style={styles.centered} testID="restaurant-feed-loading">
				<LoadingIndicator size="large" />
			</View>
		);
	if (ids.length === 0) {
		// 掲載が終わった料理（404）は、もう一度読み込んでも表示できない
		const canRetry = error !== null && !isNotFound(error);
		return (
			<View style={styles.centered} testID={canRetry ? "restaurant-feed-error" : "restaurant-feed-empty"}>
				<ProseText {...localeTextProps(i18n.locale, styles.message)} accessibilityRole="alert">
					{canRetry ? `${t("failed")}\n${loadProblem(error)}` : t("noMedia")}
				</ProseText>
				{canRetry ? (
					<PillButton icon={RotateCw} label={i18n.t("Common.retry")} onPress={reload} testID="restaurant-feed-retry" />
				) : (
					<PillButton icon={Store} label={t("title")} onPress={onLeave} testID="restaurant-feed-to-restaurant" />
				)}
			</View>
		);
	}
	return (
		<View style={{ height: frame.height }}>
			<DishMediaFeed entriesKey={entriesKey} idType="dish_media" renderHeader={renderHeader} onEndReached={loadMore} />
			{isDetailOpen && dish ? <DishDetailSheet dish={dish} onClose={() => setIsDetailOpen(false)} /> : null}
		</View>
	);
}

/**
 * 写真・動画の上に重ねる料理名と価格。
 *
 * 【設計】価格は、店舗が登録した写真・動画の間だけ示す（API の `price`）。投稿に写っている料理は、
 * 店舗が登録した料理と同じとは限らない。登録の無い種類では、これまでどおり口コミの価格帯を示す。
 */
function Header({
	entry,
	facts,
	dish,
	onOpenDetail,
}: {
	entry: NormalizedDishMediaEntry;
	facts: MediaFacts | undefined;
	dish: GuestDish | null;
	onOpenDetail: () => void;
}) {
	const format = useBookingFormat();
	const price = facts?.price ?? null;
	const lines = price ? priceLines(price, format) : [];
	const text = (style: object) => localeTextProps(i18n.locale, [styles.onMedia, style]);
	return (
		<View {...withWritingDirection(isRtlLocale(i18n.locale) ? "rtl" : "ltr", styles.header)}>
			<Text {...text(styles.name)} numberOfLines={3} accessibilityRole="header" testID="restaurant-feed-dish-name">
				{facts?.name ?? resolveDishCategoryLabel(entry.dish.categoryLabels, i18n.locale)}
			</Text>
			{price ? (
				<View testID="restaurant-feed-dish-price">
					{lines.length > 0 ? (
						<View style={styles.prices}>
							{/* 「（税込）」だけが次の行に残らないよう、最後の価格と 1 つの文字列にする */}
							{lines.map(({ slot, amount }, index) => (
								<Text key={slot ?? "all"} {...text(styles.slot)}>
									{slot ? `${slot} ` : null}
									<Text style={styles.amount}>{amount}</Text>
									{index === lines.length - 1 ? <Text style={styles.tax}>{` ${t("taxMark")}`}</Text> : null}
								</Text>
							))}
						</View>
					) : null}
					{price.note ? (
						<ProseText {...text(lines.length > 0 ? styles.note : styles.slot)} numberOfLines={2}>
							{price.note}
						</ProseText>
					) : lines.length === 0 ? (
						<Text {...text(styles.slot)}>{i18n.t("Restaurant.detail.menu.askPrice")}</Text>
					) : null}
				</View>
			) : dish ? null : (
				<DishPriceBand priceBand={entry.dish.priceBand} style={styles.onMedia} testID="restaurant-feed-price-band" />
			)}
			<View style={styles.actions}>
				{facts ? <OriginLabel origin={facts.origin} isLarge testID={`restaurant-feed-origin-${facts.origin}`} /> : null}
				{price && dish?.isSoldOut ? (
					<View style={styles.soldOut} testID="restaurant-feed-sold-out">
						<Text style={styles.soldOutText}>{t("soldOut")}</Text>
					</View>
				) : null}
				{dish ? (
					<PillButton label={t("detail")} onPress={onOpenDetail} isForward testID="restaurant-feed-dish-detail" />
				) : null}
			</View>
		</View>
	);
}

/** 写真・動画の上の小さい操作。見た目の高さ 32 に対し、押せる範囲を 44 にする（ブラウザーでは hitSlop が効かない） */
function PillButton({
	icon: Icon,
	label,
	onPress,
	isForward = false,
	testID,
}: {
	icon?: LucideIcon;
	label: string;
	onPress: () => void;
	isForward?: boolean;
	testID: string;
}) {
	return (
		<Pressable onPress={onPress} accessibilityRole="button" style={styles.pillTarget} testID={testID}>
			{({ pressed }) => (
				<View style={[styles.pill, Icon && styles.pillOnBlack, pressed && styles.pressed]}>
					{Icon ? <Icon size={14} color={FixedColors.onMedia} /> : null}
					<Text style={styles.pillText} numberOfLines={1}>
						{label}
					</Text>
					{isForward ? <ForwardIcon size={14} color={FixedColors.onMedia} /> : null}
				</View>
			)}
		</Pressable>
	);
}

// 写真・動画の上に重ねる文字は、テーマで変えない固定の色とする
const styles = StyleSheet.create({
	centered: { flex: 1, alignItems: "center", justifyContent: "center", gap: 8, padding: 24 },
	message: { fontSize: 15, lineHeight: 23, textAlign: "center", color: FixedColors.onMedia },
	// 「閉じる」は書字方向にかかわらず右上にあるため、左右を固定して余白を取る
	header: { gap: 4, marginRight: 40 },
	onMedia: { color: FixedColors.onMedia, ...mediaTextShadow },
	name: { fontSize: 24, lineHeight: 32, fontWeight: "700" },
	prices: { flexDirection: "row", flexWrap: "wrap", alignItems: "baseline", columnGap: 12 },
	slot: { fontSize: 14, lineHeight: 24, fontWeight: "600" },
	amount: { fontSize: 17, fontWeight: "700" },
	tax: { fontSize: 12, fontWeight: "500" },
	note: { fontSize: 12, lineHeight: 18, fontWeight: "500" },
	actions: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 8 },
	soldOut: { height: 24, paddingHorizontal: 8, borderRadius: 4, backgroundColor: "rgba(0, 0, 0, 0.6)" },
	soldOutText: { fontSize: 12, lineHeight: 24, fontWeight: "700", color: FixedColors.onMedia },
	pillTarget: { minHeight: 44, justifyContent: "center" },
	pill: {
		flexDirection: "row",
		alignItems: "center",
		gap: 4,
		height: 32,
		paddingHorizontal: 12,
		borderRadius: 16,
		backgroundColor: "rgba(0, 0, 0, 0.5)",
	},
	// 写真・動画が無い画面（黒い背景）に置く操作。アイコンを付けるのはこの操作だけである
	pillOnBlack: { backgroundColor: "rgba(255, 255, 255, 0.2)" },
	pressed: { opacity: 0.6 },
	pillText: { fontSize: 13, lineHeight: 18, fontWeight: "600", color: FixedColors.onMedia },
});
