import React, { useCallback, useEffect, useMemo, useRef } from "react";
import { FlatList, RefreshControl, View, StyleSheet } from "react-native";
import { ImageOff } from "lucide-react-native";
import { LoadingIndicator } from "@/components/LoadingIndicator";
import { ImageCard } from "@/components/ImageCardGrid";
import { FixedColors, type Palette } from "@/constants/Palette";
import { useAppTheme, useThemedStyles } from "@/contexts/ThemeProvider";
import { Text } from "react-native";
import { DishRating } from "@/components/DishRating";
import { labelWithPr, PrBadge } from "@/components/PrBadge";
import { RetryButton } from "@/components/RetryButton";
import { thumbnailTextShadow } from "@/constants/mediaStyles";
// #1629 料理の表示名は `dish_categories.labels` から locale で引く（`dishes.name` は使わない）。
// #1779 で `dishes.name` は列ごと削除した。
import { resolveDishCategoryLabel } from "@/features/myDishes/dishCategoryLabel";
import { guestPosts } from "@/features/restaurant/lib/posts";
import { BalancedText } from "@/components/BalancedText";
import i18n from "@/lib/i18n";
import {
	type NormalizedDishMediaEntry,
	selectEntryByMediaId,
	selectIdsByKey,
	useDishMediaEntriesStore,
} from "@/stores/useDishMediaEntriesStore";
import { useRestaurantDishMediaFetcher } from "../../hooks/useRestaurantDishMediaFetcher";
import { shallow } from "zustand/shallow";
import { mapReviewsKey } from "../../constants";

interface RestaurantReviewsTabProps {
	/** レストランID（Google Place ID） */
	restaurantId: string;
	/**
	 * レビューアイテムをタップした時のハンドラ: index, dishMediaId を渡す。
	 *
	 * #1386 【設計】必須にしてある。以前は «未指定なら自分で `DishMediaModal`（BlurModal・既定 z1100）を
	 * 重ねてフィードを出す» という第 2 の挙動を持っていて、同じタブが呼び出し元によって
	 * 「push する / オーバーレイを重ねる」のどちらにもなっていた。重なり順は呼び出し側の
	 * 手動 zIndex 任せで、親（店詳細シート）と同値のまま下へ潜りうる状態だった（#1350 §D）。
	 * 押した先を決めるのは «画面» の責務なので、ここでは受け取るだけにする。
	 */
	onItemPress: (index: number, dishMediaId: string) => void;
	/** 一覧の先頭に置く、店舗のカード */
	listHeader: React.ReactElement;
	/** カードの下の見出し。スクロールしても上端に残す */
	tabBar: React.ReactElement;
	/**
	 * #2235 内容を登録している店舗だけ。投稿と登録した料理を 1 つの一覧にまとめた行を作る（`RestaurantDishes.tsx`）。
	 * null のときは、見出しと投稿を並べる
	 */
	dishRows?: DishRows | null;
	/** 何を並べるかがまだ決まらない。並べた後に順序が入れ替わらないように、読み込み中の表示にする */
	isPending?: boolean;
	/** 一覧の絞り込み。変わったら、一覧の先頭から見せる */
	filterKey?: string | null;
	/** 投稿の再試行・引き下げての更新と同時に行う処理 */
	onRefresh?: () => void;
}

/** 一覧の 1 行 */
export type RestaurantListRow = { key: string; element: React.ReactElement };
export type DishRows = (posts: readonly NormalizedDishMediaEntry[], hasMorePosts: boolean) => RestaurantListRow[];

const COLUMNS = 3;
/** スクロールしても上端に残す行。見出し（基本形）と、メニューの絞り込み */
const STICKY_KEYS = ["tabs", "menus"];

/**
 * #1264 投稿が 1 件も無いときの面。
 *
 * ⚠️ **ここが無いと «見出しの下が真っ白» になる。** 本番の自社 UGC は 90 日で 21 件しか無く、
 * ほとんどの店でこのタブは空である。#1264 の完了条件
 * «レビュー、または **適切な「レビューなし」状態** を表示できる» はこの面のことで、
 * それまで 1 度も描かれていなかった。
 *
 * ⚠️ **投稿ボタンをここへ置かないこと。** #1629 でオーナーが «写真・動画を投稿» を
 * この画面から外し、投稿は «食べたを記録» のフローへ 1 本化すると決めている。
 * 案内文はそのフロー（画面下のタブから辿れる）を指す。
 * デザインガイドライン §4 の «案内文が指す導線がその画面から実際に辿れること» は、
 * タブバーが常に見えているので満たしている。
 */
function ReviewsEmptyState() {
	const styles = useThemedStyles(createEmptyStyles);
	const { colors } = useAppTheme();
	return (
		<View style={styles.container} testID="restaurant-reviews-empty">
			<ImageOff size={28} color={colors.textTertiary} />
			<Text style={styles.title}>{i18n.t("Restaurant.detail.reviews.empty.title")}</Text>
			<BalancedText style={styles.description}>{i18n.t("Restaurant.detail.reviews.empty.description")}</BalancedText>
		</View>
	);
}

/**
 * #1264 取得に失敗したときの面。
 *
 * ⚠️ **空と同じ見た目にしないこと。** «まだ投稿がありません» と出すと、
 * 通信が落ちているだけなのに «この店には投稿が無い» と読ませてしまう。
 */
function ReviewsErrorState({ onRetry }: { onRetry: () => void }) {
	const styles = useThemedStyles(createEmptyStyles);
	return (
		<View style={styles.container} testID="restaurant-reviews-error">
			<Text style={styles.title}>{i18n.t("Restaurant.detail.reviews.error.title")}</Text>
			<View style={styles.retry}>
				<RetryButton onPress={onRetry} testID="restaurant-reviews-retry" />
			</View>
		</View>
	);
}

const createEmptyStyles = (c: Palette) =>
	StyleSheet.create({
		container: {
			alignItems: "center",
			justifyContent: "center",
			paddingVertical: 48,
			paddingHorizontal: 24,
			gap: 8,
		},
		title: {
			fontSize: 15,
			fontWeight: "700",
			color: c.textPrimaryAlt,
			textAlign: "center",
		},
		description: {
			fontSize: 13,
			lineHeight: 19,
			color: c.textSecondary,
			textAlign: "center",
		},
		retry: { marginTop: 4 },
	});

/**
 * 店舗詳細の一覧。店舗のカード → 見出し → 投稿の 3 列の格子（登録のある店舗では料理の一覧）を、1 つのスクロールで流す。
 *
 * #454 【設計】useDishMediaEntriesStore の Pagination API を利用してレストランの料理メディアを取得する。
 * #2235 【設計】カードを固定のヘッダーに置くと、カードに触れてもスクロールできず、営業時間を開いた
 * 小さい画面では投稿まで到達できない。カードも一覧の中に入れ、見出しだけを上端に残す。
 */
export function RestaurantReviewsTab({
	restaurantId,
	onItemPress,
	listHeader,
	tabBar,
	dishRows = null,
	isPending = false,
	filterKey = null,
	onRefresh,
}: RestaurantReviewsTabProps) {
	const { colors } = useAppTheme();
	// #454 【設計】画面用途キー "mapReviews" でストアからデータ取得
	const entriesKey = useMemo(() => mapReviewsKey(restaurantId), [restaurantId]);
	const fetchInitialByKey = useDishMediaEntriesStore((s) => s.fetchInitialByKey);
	const fetchMoreByKey = useDishMediaEntriesStore((s) => s.fetchMoreByKey);
	const { ids, isLoading, hasFetchedInitial, hasNextPage, error } = useDishMediaEntriesStore(
		selectIdsByKey(entriesKey, "dish_media"),
		shallow,
	);

	// #454 【設計】データ取得用の fetcher 関数
	// #1386 フィードのルートと共有するため hooks/useRestaurantDishMediaFetcher.ts へ移した
	const fetcher = useRestaurantDishMediaFetcher(restaurantId);

	// コンポーネントのマウント時、またはレストランIDが変更された時にデータを初期読み込み
	//
	// ⚠️ `!error` を必ず条件へ入れること。取得が失敗したときストアは `hasFetchedInitial` を
	// false のまま `isLoading` を false へ戻すので（stores/useDishMediaEntriesStore.ts の
	// handleAsyncAction）、error を見ないと **失敗するたびに再取得して無限ループする**。
	// #1388 のレビュー指摘: 同じ entriesKey・同じ fetcher を使う feed ルート
	// （app/[locale]/restaurant/[restaurantId]/feed.tsx）にはこのガードが
	// 入っていたが、こちら側だけ抜けていた。«同じものが 2 つあって片方だけ直る» 形なので揃える
	useEffect(() => {
		if (restaurantId && !hasFetchedInitial && !isLoading && !error) {
			fetchInitialByKey(entriesKey, {}, fetcher);
		}
	}, [restaurantId, entriesKey, fetchInitialByKey, fetcher, hasFetchedInitial, isLoading, error]);

	// クリーンアップ用（entriesKey が変わる/アンマウント時だけ）
	useEffect(() => {
		return () => {
			useDishMediaEntriesStore.getState().clearByKey(entriesKey);
		};
	}, [entriesKey]);

	const handleItemPress = useCallback(
		(index: number, dishMediaId: string) => {
			onItemPress(index, dishMediaId);
		},
		[onItemPress],
	);

	// グリッドアイテムのレンダリング関数
	const renderReviewItem = useCallback(
		(id: string, index: number) => {
			const entry = selectEntryByMediaId(id)(useDishMediaEntriesStore.getState());
			if (!entry) return <View key={id} />; // エントリが存在しない場合は空ビューを返す

			return (
				<ImageCard
					key={id}
					// #1629 押下先が feed へ変わったので e2e から掴めるようにする。
					// 位置つきで開くこと（initialIndex）を確かめるため、タイルは複数出ても同じ id でよい
					testID="restaurant-review-tile"
					item={{
						id: entry.dish_media.id,
						imageUrl: entry.dish_media.thumbnailImageUrl ?? "",
						title: labelWithPr(
							entry.dish_media.sponsorship,
							resolveDishCategoryLabel(entry.dish.categoryLabels, i18n.locale) ??
								i18n.t("ImageCardGrid.openItemDetails"),
						),
					}}
					onPress={() => handleItemPress(index, entry.dish_media.id)}>
					<PrBadge sponsorship={entry.dish_media.sponsorship} style={styles.prBadge} />
					<View style={styles.reviewCardOverlay}>
						<BalancedText style={styles.reviewCardTitle}>
							{resolveDishCategoryLabel(entry.dish.categoryLabels, i18n.locale)}
						</BalancedText>
						{/* #1667 0 件のときは何も描かない。判定は DishRating に閉じてある */}
						<DishRating
							averageRating={entry.dish.averageRating}
							reviewCount={entry.dish.reviewCount}
							countStyle={styles.reviewCardRatingText}
							onMedia
							testID="restaurant-review-card-rating"
						/>
					</View>
				</ImageCard>
			);
		},
		[handleItemPress],
	);

	const handleLoadMore = useCallback(() => {
		fetchMoreByKey(entriesKey, {}, fetcher);
	}, [entriesKey, fetchMoreByKey, fetcher]);

	const handleRefresh = useCallback(() => {
		fetchInitialByKey(entriesKey, {}, fetcher);
		onRefresh?.();
	}, [entriesKey, fetchInitialByKey, fetcher, onRefresh]);

	/**
	 * #1264 空の面を出してよいのは «取り終えて 0 件だったとき» だけ。
	 *
	 * ⚠️ 条件を付けないと、開いた瞬間に «まだ投稿がありません» が一瞬出てから
	 * タイルが現れる（取得できているのに «無い» と読ませる）。
	 */
	const data = useMemo((): RestaurantListRow[] => {
		const tabs = dishRows ? [] : [{ key: "tabs", element: tabBar }];
		const loading = { key: "loading", element: <LoadingIndicator size="large" /> };
		const failure = { key: "error", element: <ReviewsErrorState onRetry={handleRefresh} /> };
		const posts = guestPosts(ids);
		if (isPending) return [loading];
		const isSettled = posts.length > 0 || Boolean(error) || (hasFetchedInitial && (dishRows !== null || !isLoading));
		if (!isSettled) return [...tabs, loading];

		if (dishRows) {
			const state = useDishMediaEntriesStore.getState();
			const entries = posts.flatMap((id) => selectEntryByMediaId(id)(state) ?? []);
			const rows = dishRows(entries, hasNextPage);
			// 投稿を取得できなくても、店舗が登録した料理は表示する
			if (error) return [...rows, failure];
			return rows.length > 0 ? rows : [{ key: "empty", element: <ReviewsEmptyState /> }];
		}
		const rows: RestaurantListRow[] = [];
		for (let start = 0; start < posts.length; start += COLUMNS) {
			rows.push({
				key: `posts-${posts[start]!}`,
				element: (
					<View style={styles.reviewsRow}>
						{posts.slice(start, start + COLUMNS).map((id, column) => renderReviewItem(id, start + column))}
					</View>
				),
			});
		}
		const [first, ...rest] =
			rows.length > 0 ? rows : [error ? failure : { key: "empty", element: <ReviewsEmptyState /> }];
		// 見出しと 1 行目の間隔。見出しの側に付けると、上端に残っている間も余白が写真を隠す
		return [...tabs, { key: first!.key, element: <View style={styles.firstRow}>{first!.element}</View> }, ...rest];
	}, [
		ids,
		error,
		hasFetchedInitial,
		hasNextPage,
		isLoading,
		isPending,
		dishRows,
		tabBar,
		renderReviewItem,
		handleRefresh,
	]);

	// 下へ進んだ状態で絞り込みを変えたら、一覧の先頭から見せる
	const listRef = useRef<FlatList<RestaurantListRow>>(null);
	const headerHeight = useRef(0);
	const offset = useRef(0);
	useEffect(() => {
		if (offset.current > headerHeight.current)
			listRef.current?.scrollToOffset({ offset: headerHeight.current, animated: false });
	}, [filterKey]);
	// 店舗のカード（ListHeaderComponent）が 0 のため、行の番号に 1 を足す
	const sticky = data.findIndex(({ key }) => STICKY_KEYS.includes(key)) + 1;

	return (
		<FlatList
			ref={listRef}
			style={styles.list}
			data={data}
			keyExtractor={({ key }) => key}
			renderItem={({ item }) => item.element}
			ListHeaderComponent={
				<View onLayout={({ nativeEvent }) => (headerHeight.current = nativeEvent.layout.height)}>{listHeader}</View>
			}
			stickyHeaderIndices={sticky > 0 ? [sticky] : undefined}
			contentContainerStyle={styles.reviewsContent}
			showsVerticalScrollIndicator={false}
			onScroll={({ nativeEvent }) => (offset.current = nativeEvent.contentOffset.y)}
			scrollEventThrottle={16}
			onEndReached={handleLoadMore}
			onEndReachedThreshold={0.5}
			refreshControl={
				<RefreshControl
					refreshing={isLoading}
					onRefresh={handleRefresh}
					colors={[colors.brand]}
					tintColor={colors.brand}
				/>
			}
		/>
	);
}

// 既存のスタイルを完全に維持
const styles = StyleSheet.create({
	list: { flex: 1 },
	reviewsContent: {
		paddingBottom: 24,
	},
	firstRow: { paddingTop: 24 },
	reviewsRow: {
		flexDirection: "row",
		gap: 1,
		paddingHorizontal: 16,
	},
	prBadge: { position: "absolute", top: 8, left: 8 },
	reviewCardOverlay: {
		position: "absolute",
		bottom: 8,
		left: 8,
		right: 8,
		flexDirection: "column",
		justifyContent: "space-between",
	},
	reviewCardTitle: {
		fontSize: 12,
		fontWeight: "600",
		// 写真（ImageCard）の上に載る文字なのでテーマで振らない固定色
		color: FixedColors.onMedia,
		marginBottom: 4,
		...thumbnailTextShadow,
	},
	reviewCardRatingText: {
		fontSize: 10,
		color: FixedColors.onMedia,
		...thumbnailTextShadow,
	},
});
