import React, { useCallback, useEffect } from "react";
import { asApiList } from "@/lib/apiList";
import { View, Text, StyleSheet } from "react-native";
import { router } from "expo-router";
import { GridList } from "@/components/collapsible-tabs/GridList";
import { ImageCard } from "@/components/ImageCardGrid";
import { EmptyState } from "@/components/EmptyState";
import { DishRating } from "@/components/DishRating";
import { labelWithPr, PrBadge } from "@/components/PrBadge";
// #1629 / #1779 `dishes.name` は廃止。カテゴリの表記を locale で引く。
import { resolveDishCategoryLabel } from "@/features/myDishes/dishCategoryLabel";
import { DeletedMediaTombstone } from "@/components/DeletedMediaTombstone";
import i18n from "@/lib/i18n";
import { useAPICall } from "@/hooks/useAPICall";
import { useHaptics } from "@/hooks/useHaptics";
import { useLogger } from "@/hooks/useLogger";
import { useDishMediaEntriesStore, selectIdsByKey, selectEntryByMediaId } from "@/stores/useDishMediaEntriesStore";
import { useLocale } from "@/hooks/useLocale";
import type { QueryMeLikedDishMediaResponse } from "@shared/api/v1/res";
import type { QueryMeLikedDishMediaDto } from "@shared/api/v1/dto";
import { shallow } from "zustand/shallow";
import { mediaTextShadow } from "@/constants/Elevation";
import { FixedColors } from "@/constants/Palette";

export const profileLikesEntriesKey = "profileLikes" as const;

export function LikeTab() {
	const { callBackend } = useAPICall();
	const { lightImpact } = useHaptics();
	const { logFrontendEvent } = useLogger();
	const { locale } = useLocale();

	// #454 【設計】画面用途キー "profileLikes" でストアからデータ取得
	const fetchInitialByKey = useDishMediaEntriesStore((s) => s.fetchInitialByKey);
	const fetchMoreByKey = useDishMediaEntriesStore((s) => s.fetchMoreByKey);
	const { ids, isLoading, isLoadingMore, error, hasFetchedInitial } = useDishMediaEntriesStore(
		selectIdsByKey(profileLikesEntriesKey, "dish_media"),
		shallow,
	);

	// #454 【設計】データ取得用の fetcher 関数
	const fetcher = useCallback(
		async ({ cursor }: { cursor?: string | null }) => {
			const response = await callBackend<QueryMeLikedDishMediaDto, QueryMeLikedDishMediaResponse>(
				"v1/users/me/liked-dish-media",
				{
					method: "GET",
					requestPayload: cursor ? { cursor } : {},
				},
			);
			return {
				// #1375 `|| []` は null / undefined しか止めない。`data: {}` のような
				// «形は返ったが配列ではない» 応答は素通りする（lib/apiList.ts 参照）
				data: asApiList(response.data),
				nextCursor: response.nextCursor,
			};
		},
		[callBackend],
	);

	/*
	#1375（全画面のクラッシュ棚卸し）⚠️ **`error` を条件から外さないこと。**

	`handleAsyncAction`（`stores/useDishMediaEntriesStore.ts`）は取得に失敗したとき
	`hasFetchedInitialByKey` を **false のまま** `isLoading` を false に戻す。
	`error` を見ないと «失敗 → isLoading が落ちる → effect 再実行 → また失敗» で
	**無限に叩き続ける**（オフライン・500・401 のいずれでも起きる）。

	同じ罠は `RestaurantReviewsTab.tsx` と `restaurant/[restaurantId]/feed.tsx` に
	申し送り付きで塞がれている。**ここだけ抜けていた。**
	*/
	useEffect(() => {
		if (hasFetchedInitial || isLoading || error) return;
		fetchInitialByKey(profileLikesEntriesKey, {}, fetcher);
		// `profileLikesEntriesKey` は 21 行目のモジュール定数なので依存に含めない
	}, [fetchInitialByKey, fetcher, hasFetchedInitial, isLoading, error]);

	const handleItemPress = useCallback(
		(dishMediaId: string, index: number) => {
			lightImpact();
			router.push({
				pathname: "/[locale]/(tabs)/profile/food",
				params: { locale, startIndex: index, tabName: profileLikesEntriesKey },
			});
			logFrontendEvent({
				event_name: "dish_media_entry_selected",
				error_level: "log",
				payload: { dishMediaId, entriesKey: profileLikesEntriesKey },
			});
		},
		[lightImpact, locale, logFrontendEvent],
	);

	const handleSearchByMood = useCallback(() => {
		lightImpact();
		router.push({
			pathname: "/[locale]/(tabs)/search",
			params: { locale },
		});
		logFrontendEvent({
			event_name: "likes_empty_search_navigation",
			error_level: "log",
			payload: { source: "likes_empty_state" },
		});
	}, [lightImpact, locale, logFrontendEvent]);

	const renderLikeItem = useCallback(
		({ item, index }: { item: { id: string }; index: number }) => {
			const entry = selectEntryByMediaId(item.id)(useDishMediaEntriesStore.getState());
			if (!entry) return <View />; // エントリが存在しない場合は空ビューを返す

			/*
			#1513 【設計】投稿が削除済みなら、行を消さずに墓標「削除されました」を出す。

			いいねの行（`reactions` / `dish_media_likes`）は dish_media を論理削除しても残る。
			ここで行ごと消すと «いいねしたはずなのに一覧に無い» になり、利用者からは
			アプリの不具合と区別が付かない。API 側も `includeDeleted: true` で削除済みを
			返すようにしてある（`getDishMediaEntriesByIds` の JSDoc）。

			⚠️ 押せなくすること。遷移先の全画面フィードには実体が無い
			（サーバーは削除済みの `mediaUrl` / `thumbnailImageUrl` を null で返す）。
			*/
			if (entry.dish_media.deleted_at != null) {
				// 寸法をカードと揃えるため `ImageCard` をそのまま使い、絵の上へ墓標をかぶせる
				// （タイル幅は `useContentWidth()` と aspectRatio から ImageCard が自分で決める。
				//   ここで別の箱を作ると列幅がずれる）。`onPress` を渡さないので押しても何も起きない
				return (
					<ImageCard
						item={{ id: item.id, imageUrl: "", title: i18n.t("MyDishes.deleted.label") }}
						testID={`profile-liked-deleted-${item.id}`}>
						<DeletedMediaTombstone style={StyleSheet.absoluteFill} />
					</ImageCard>
				);
			}

			const gridItem = {
				id: item.id,
				imageUrl: entry.dish_media.thumbnailImageUrl ?? "",
				title: labelWithPr(
					entry.dish_media.sponsorship,
					resolveDishCategoryLabel(entry.dish.categoryLabels, i18n.locale) ?? i18n.t("ImageCardGrid.openItemDetails"),
				),
			};

			return (
				<ImageCard item={gridItem} onPress={() => handleItemPress(entry.dish_media.id, index)}>
					<PrBadge sponsorship={entry.dish_media.sponsorship} style={styles.prBadge} />
					<View style={styles.likeCardOverlay}>
						{/* #1667 0 件のときは何も描かない。判定は DishRating に閉じてある */}
						<DishRating
							averageRating={entry.dish.averageRating}
							reviewCount={entry.dish.reviewCount}
							containerStyle={styles.likeCardRating}
							countStyle={styles.likeCardRatingText}
							testID="like-card-rating"
						/>
					</View>
				</ImageCard>
			);
		},
		[handleItemPress],
	);

	const handleLoadMore = useCallback(() => {
		fetchMoreByKey(profileLikesEntriesKey, {}, fetcher);
		// `profileLikesEntriesKey` はモジュール定数（21 行目）
	}, [fetchMoreByKey, fetcher]);

	const handleRefresh = useCallback(() => {
		fetchInitialByKey(profileLikesEntriesKey, {}, fetcher);
		// `profileLikesEntriesKey` はモジュール定数（21 行目）
	}, [fetchInitialByKey, fetcher]);

	const renderEmptyState = useCallback(
		() => (
			<EmptyState
				message={i18n.t("Profile.emptyState.noLikedDishMediaEntries")}
				actionLabel={i18n.t("Profile.buttons.searchByMood")}
				onAction={handleSearchByMood}
				error={error}
				onRetry={handleRefresh}
				testID="like-tab-empty-state"
			/>
		),
		[error, handleRefresh, handleSearchByMood],
	);

	return (
		<GridList
			data={ids.map((id) => ({ id }))}
			renderItem={({ item, index }) => renderLikeItem({ item, index })}
			numColumns={3}
			contentContainerStyle={[styles.gridContent, ids.length === 0 && styles.gridEmpty]}
			columnWrapperStyle={styles.gridRow}
			isLoading={isLoading}
			isLoadingMore={isLoadingMore}
			refreshing={isLoading}
			onRefresh={handleRefresh}
			onEndReached={handleLoadMore}
			ListEmptyComponent={renderEmptyState}
			testID="like-tab-grid"
			// #1402 このグリッドはもう «マイページのタブのペイン» ではなく
			// «独立したルート（/[locale]/profile/liked）の中身» なので、collapsible-tabs の
			// コンテキストが無い。Tabs.FlatList のままだと実行時に落ちる
			standalone
		/>
	);
}

const styles = StyleSheet.create({
	gridContent: {
		paddingHorizontal: 16,
		paddingVertical: 8,
	},
	// 0 件・失敗の表示を、画面の中央に置くために伸ばす
	gridEmpty: {
		flexGrow: 1,
		justifyContent: "center",
	},
	gridRow: {
		gap: 1,
	},
	prBadge: { position: "absolute", top: 8, left: 8 },
	likeCardOverlay: {
		position: "absolute",
		bottom: 8,
		left: 8,
		right: 8,
	},
	likeCardRating: {
		flexDirection: "row",
		alignItems: "center",
		gap: 4,
	},
	likeCardRatingText: {
		fontSize: 12,
		// 料理写真のサムネイルの上に載る文字なのでテーマで振らない
		color: FixedColors.onMedia,
		fontWeight: "500",
		...mediaTextShadow,
	},
});
