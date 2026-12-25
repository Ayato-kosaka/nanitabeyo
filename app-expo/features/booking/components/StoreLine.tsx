import React, { type ReactNode } from "react";
import { StyleSheet, Text, View } from "react-native";
import { shallow } from "zustand/shallow";
import { RestaurantAvatar } from "@/components/RestaurantAvatar";
import type { Palette } from "@/constants/Palette";
import { useThemedStyles } from "@/contexts/ThemeProvider";
import type { BookingApi } from "@/features/booking/hooks/useBookingApi";
import { useLoad } from "@/features/booking/hooks/useLoad";
import { mapReviewsKey } from "@/features/map/constants";
import { localeTextProps } from "@/features/restaurant/lib/writingDirection";
import { BalancedText } from "@/components/BalancedText";
import i18n from "@/lib/i18n";
import { selectEntryByMediaId, selectIdsByKey, useDishMediaEntriesStore } from "@/stores/useDishMediaEntriesStore";

/**
 * 店舗のサムネイル。店舗詳細のカードと同じく、料理の投稿から取る。
 *
 * 【設計】店舗詳細で読み込み済みの投稿があればそれを使い、無いとき（通知や一覧から開いたとき）だけ取得する。
 * 投稿が無い店舗・取得できなかったときは何も表示しない（予約の手続きには影響させない）。
 */
function useStoreThumbnail(api: Pick<BookingApi, "thumbnail">, restaurantId: string | null, postId: string | null) {
	const { ids } = useDishMediaEntriesStore(selectIdsByKey(mapReviewsKey(restaurantId ?? ""), "dish_media"), shallow);
	const read = (id: string | null | undefined) =>
		id ? selectEntryByMediaId(id)(useDishMediaEntriesStore.getState())?.dish_media.thumbnailImageUrl : undefined;
	const known = read(postId) || read(ids[0]);
	const { data } = useLoad(known ? null : restaurantId, (signal) => api.thumbnail(restaurantId!, signal));
	return known || data;
}

/** どの店舗の予約かを示す 1 行。店舗詳細のカードと同じ、料理のサムネイルと店舗名の組 */
export function StoreLine({
	api,
	storeName,
	restaurantId,
	postId = null,
	title,
	note,
	hasThumbnail = true,
	children,
}: {
	api: Pick<BookingApi, "thumbnail">;
	storeName: string;
	restaurantId: string | null;
	/** 予約のきっかけになった投稿 */
	postId?: string | null;
	/** 店舗名の上に、先に見せる 1 行（予約の一覧の日時） */
	title?: string;
	note?: string;
	/** 同じ所に大きい写真がある場合は false */
	hasThumbnail?: boolean;
	/** 店舗名の下に添えるもの（選んで来た特典） */
	children?: ReactNode;
}) {
	const styles = useThemedStyles(createStyles);
	const uri = useStoreThumbnail(api, hasThumbnail ? restaurantId : null, postId);
	return (
		<View style={styles.line}>
			{hasThumbnail && uri ? (
				<RestaurantAvatar uri={uri} style={styles.thumbnail} accessibilityLabel={storeName} />
			) : null}
			<View style={styles.text}>
				{title ? <Text {...localeTextProps(i18n.locale, styles.title)}>{title}</Text> : null}
				<BalancedText {...localeTextProps(i18n.locale, title ? styles.store : styles.name)} testID="booking-store-name">
					{storeName}
				</BalancedText>
				{note ? <Text {...localeTextProps(i18n.locale, styles.note)}>{note}</Text> : null}
				{children}
			</View>
		</View>
	);
}

const createStyles = (c: Palette) =>
	StyleSheet.create({
		// flex: 1 を付けない。縦に並べた中では、ネイティブで高さが 0 になる
		line: { flexDirection: "row", alignItems: "center", gap: 12 },
		thumbnail: { width: 60, height: 60, borderRadius: 20 },
		text: { flex: 1, gap: 2 },
		name: { fontSize: 18, lineHeight: 25, fontWeight: "bold", color: c.textStrong },
		title: { fontSize: 16, lineHeight: 23, fontWeight: "700", color: c.textStrong },
		store: { fontSize: 14, lineHeight: 20, color: c.textPrimaryAlt },
		note: { fontSize: 13, lineHeight: 19, color: c.textSecondary },
	});
