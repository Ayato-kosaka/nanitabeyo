import React, { useCallback, useEffect, useState } from "react";
import { LoadingIndicator } from "@/components/LoadingIndicator";
import { View, StyleSheet, TouchableOpacity } from "react-native";
import { Share2 } from "lucide-react-native";
import { useLocalSearchParams, router } from "expo-router";
import { LoadFailure, MissingBody } from "@/features/booking/components/BookingStates";
import { isMissing } from "@/features/booking/lib/problem";
import { SelectedRestaurantDetails } from "@/features/restaurant/components/SelectedRestaurantDetails";
// #1666 営業時間などはこの画面が取ってきて渡す（表示コンポーネントは取りに行かない）
import { useRestaurantOpeningHours } from "@/features/restaurant/hooks/useRestaurantOpeningHours";
import { useRestaurantProfile } from "@/features/restaurant/hooks/useRestaurantProfile";
import { useStoreActionLog } from "@/features/restaurant/hooks/useStoreActionLog";
import { useStorePage } from "@/features/restaurant/hooks/useStorePage";
import { useRestaurantStore, type RestaurantEntry } from "@/stores/useRestaurantStore";
import { useAPICall } from "@/hooks/useAPICall";
import { useHaptics } from "@/hooks/useHaptics";
import { useSnackbar } from "@/contexts/SnackbarProvider";
import { useLogger } from "@/hooks/useLogger";
import type { GetRestaurantByIdResponse } from "@shared/api/v1/res";
import type { StoreAction } from "@shared/contracts/analytics";
import { buildRestaurantSharePath } from "@shared/api/v1/constants/shareLinks";
import { readBookingLink } from "@shared/domain/guestBooking";
import i18n from "@/lib/i18n";
import { generateShareUrl, handleShare } from "@/lib/share";
import { resolvePublicLocale } from "@/constants/seoLocales";
import { ScreenHeader } from "@/components/ScreenHeader";
import { useLocale } from "@/hooks/useLocale";
import { type Palette } from "@/constants/Palette";
import { useAppTheme, useThemedStyles } from "@/contexts/ThemeProvider";
import { useAndroidHardwareBack } from "@/hooks/useAndroidHardwareBack";

/*
 * 店舗詳細画面（アプリ唯一の店舗詳細）。取得・戻る・共有を持ち、描くのは
 * `features/restaurant/components/SelectedRestaurantDetails.tsx`。
 *
 * 到達経路は 店舗選択 / 地図・検索結果 / URL 直リンク / 共有リンク（`/s/restaurants/:id`）。
 * どれも `restaurantId` だけで成立する（実体はストアのキャッシュ優先で、無ければ API を引く）。
 */
export default function RestaurantDetailScreen() {
	const styles = useThemedStyles(createStyles);
	const { colors } = useAppTheme();
	const { restaurantId, post, coupon } = useLocalSearchParams<{
		restaurantId: string;
		post?: string;
		/** #2234 店舗提案で押した特典のクーポン */
		coupon?: string;
	}>();
	// #2194 どの投稿を見て来たか。予約の画面と同じ読み方で、形の違う値は無かったことにする
	const { dishMediaId: fromPostId } = readBookingLink(new URLSearchParams({ post: post ?? "" }).toString());
	const { lightImpact } = useHaptics();
	const { callBackend } = useAPICall();
	const { showSnackbar } = useSnackbar();
	const { logFrontendEvent } = useLogger();
	const { locale } = useLocale();

	const [isLoading, setIsLoading] = useState(false);
	const [error, setError] = useState<unknown>(null);
	const [round, setRound] = useState(0);
	const [restaurant, setRestaurant] = useState<RestaurantEntry | undefined>(undefined);
	// #1666 営業時間。取れていない・持っていない店では null で、表示側が欄ごと出さない
	const {
		hours: openingHours,
		hasFailed: hasHoursFailed,
		reload: reloadHours,
	} = useRestaurantOpeningHours(restaurantId);
	// #2194 住所・電話・SNS と、店舗が自分で登録した内容。使っていない店舗では 1 件も問い合わせず null が返る
	const profile = useRestaurantProfile(restaurantId);
	const store = useStorePage(restaurantId, profile, fromPostId);
	/** 取得できなかったものだけを、もう一度取得する */
	const handleRetryParts = () => {
		if (hasHoursFailed) reloadHours();
		store.retry();
	};

	/**
	 * #1386 【設計】戻る導線。履歴があれば back（出発点の地図・店舗選択がマウントされたまま
	 * 残っているので、URL に出ていない画面内 state ごと復帰できる）。
	 * 履歴が無い着地（URL 直リンク / リロード / UI カタログの直遷移）だけが例外で、そこは
	 * 戻る先が存在しないため `router.back()` が «何も起きない行き止まり» になる。
	 * #1396 【設計】倒す先はレビュータブから my-dishes タブへ差し替わった
	 * （この画面が置かれているスタックの根がそこだから）。
	 */
	const handleBack = useCallback(() => {
		lightImpact();
		if (router.canDismiss()) {
			router.back();
			return;
		}
		router.replace({ pathname: "/[locale]/(tabs)/my-dishes", params: { locale } });
	}, [lightImpact, locale]);

	/** #2194 店は 1 つの固定 URL を持つので、共有リンクの発行（通信）を待たずに共有できる */
	const restaurantName = restaurant?.restaurant.name;
	const handleShareRestaurant = useCallback(async () => {
		lightImpact();
		logFrontendEvent({
			event_name: "restaurant_detail_action",
			error_level: "log",
			payload: { restaurant_id: restaurantId, action: "share" },
		});
		const url = generateShareUrl(buildRestaurantSharePath(restaurantId, resolvePublicLocale(locale)));
		await handleShare(url, restaurantName, undefined, undefined, showSnackbar);
	}, [lightImpact, locale, logFrontendEvent, restaurantId, restaurantName, showSnackbar]);

	// #1961 システムの戻る（Android）も、この画面の戻る導線へ倒す。
	// 繋がないと、共有リンクで着地したときスタックが 1 枚なので OS がアプリを終了する。
	useAndroidHardwareBack(handleBack);

	/*
	 * #1264 【設計】**画面が開いたことを、無条件に 1 回だけ記録する。**
	 *
	 * ⚠️ この下の `*_loaded` は «API を叩いて成功したとき» にしか出ない。キャッシュがある
	 * ときは early return するので、`fromCache: true` は **一度も記録されたことがない**
	 * （本番 90 日で 0 行。実測）。この画面はほぼ常にキャッシュ経由で開かれるため、
	 * «何回開かれたか» が本番で 1 件も取れていなかった。
	 *
	 * リポジトリの既存の慣習（`screen_view` + `payload.screen`）に合わせる。
	 * ⚠️ 旧ビルドが出している `screen: "review"` とは**別の名前**にすること。
	 * 現行コードに出所が無いイベントと混ぜると、世代の違うものを縦に並べた偽のファネルになる。
	 */
	useEffect(() => {
		logFrontendEvent({
			event_name: "screen_view",
			error_level: "log",
			payload: { screen: "restaurant_detail" },
		});
	}, [logFrontendEvent]);

	const logStoreAction = useStoreActionLog();
	const handleStoreAction = useCallback(
		(action: StoreAction) =>
			void logStoreAction(restaurantId, { action, place: "store_page", dishMediaId: fromPostId }),
		[fromPostId, logStoreAction, restaurantId],
	);
	useEffect(() => {
		if (restaurantId) handleStoreAction("page_view");
	}, [handleStoreAction, restaurantId]);

	// #644 【設計】restaurant.id でレストラン詳細を取得（ストアキャッシュ優先）
	useEffect(() => {
		if (!restaurantId) return;

		// まずストアから取得し、あればそれを使う
		const cached = useRestaurantStore.getState().getById(restaurantId);
		if (cached) {
			setRestaurant(cached);
			return;
		}

		// キャッシュがない場合は最新情報を取得して更新
		const fetchRestaurant = async () => {
			setIsLoading(true);
			setError(null);

			try {
				const response = await callBackend<Record<string, never>, GetRestaurantByIdResponse>(
					`v1/restaurants/${restaurantId}`,
					{
						method: "GET",
						requestPayload: {},
					},
				);

				const entry: RestaurantEntry = {
					restaurant: response.restaurant,
					meta: response.meta,
				};

				// ストアに保存
				const { upsert } = useRestaurantStore.getState();
				upsert(entry);
				setRestaurant(entry);
				logFrontendEvent({
					event_name: "restaurant_detail_loaded",
					error_level: "log",
					payload: { restaurantId, fromCache: !!cached },
				});
			} catch (err) {
				const errorMessage = err instanceof Error ? err.message : "Failed to load restaurant";
				setError(err);

				logFrontendEvent({
					event_name: "restaurant_detail_load_error",
					error_level: "error",
					payload: { restaurantId, error: errorMessage },
				});
			} finally {
				setIsLoading(false);
			}
		};

		fetchRestaurant();
	}, [restaurantId, callBackend, logFrontendEvent, round]);

	// #1386 【設計】ヘッダーは «データの分岐の外» に 1 つだけ置く。
	//
	// 分岐ごとに ScreenHeader を書くと、戻る導線と観測点が取得結果に依存してしまう。
	// 実際 #1388 のレビューで、loading / error 分岐にだけ testID が無く、
	// e2e-mobile が「存在しない id で直リンクして器を見る」戦略（API モックが無いため
	// そうするしかない。screens/RestaurantDetailScreen.ts 参照）を取れなくなっていた。
	// 404 でも「戻れること」と「ここが店詳細ルートであること」は成り立つべきなので、
	// ヘッダーを括り出して本文だけを差し替える。
	//
	// testID は e2e（web: pages/RestaurantDetailPage.ts / mobile: screens/RestaurantDetailScreen.ts）が
	// 「ルートであること」を見るために使う。ScreenHeader は `${testID}-title` をタイトルへ付ける
	return (
		<View style={styles.container}>
			<ScreenHeader
				title={i18n.t("Restaurant.detail.title")}
				onPressBack={handleBack}
				testID="restaurant-detail-screen"
				rightContent={
					restaurant ? (
						<TouchableOpacity
							style={styles.shareButton}
							onPress={handleShareRestaurant}
							accessibilityRole="button"
							accessibilityLabel={i18n.t("Restaurant.detail.share")}
							testID="restaurant-detail-share-button">
							<Share2 size={22} color={colors.textPrimary} />
						</TouchableOpacity>
					) : undefined
				}
			/>

			{/* #644 【設計】ローディング表示（キャッシュがない場合のみ） */}
			{isLoading && !restaurant ? (
				<View style={styles.loadingContainer}>
					<LoadingIndicator size="large" />
				</View>
			) : /* #2235 【設計】切断・混雑・障害では、その場で読み込み直せるようにする。「見つかりません」は、店舗が無いときだけ */
			error && !restaurant ? (
				<View style={styles.errorContainer}>
					{isMissing(error) ? (
						<MissingBody
							message={i18n.t("Booking.storeNotFoundTitle")}
							onBack={handleBack}
							testID="restaurant-detail-missing"
						/>
					) : (
						<LoadFailure
							error={error}
							onRetry={() => setRound((count) => count + 1)}
							testID="restaurant-detail-error"
						/>
					)}
				</View>
			) : restaurant ? (
				<SelectedRestaurantDetails
					restaurantEntry={restaurant}
					openingHours={openingHours}
					profile={profile.profile}
					store={store.page}
					isStorePending={store.isPending}
					failure={store.hasCouponFailed ? "coupon" : store.hasFailed || hasHoursFailed ? "info" : null}
					onRetry={handleRetryParts}
					openCouponId={coupon}
					onStoreAction={handleStoreAction}
				/>
			) : null}
		</View>
	);
}

const createStyles = (c: Palette) =>
	StyleSheet.create({
		container: {
			flex: 1,
			backgroundColor: c.surface,
		},
		// ブラウザーでは hitSlop が効かない。見た目の位置を変えずに、押せる範囲を 48 にする
		shareButton: { padding: 13, margin: -9 },
		loadingContainer: {
			flex: 1,
			justifyContent: "center",
			alignItems: "center",
		},
		errorContainer: {
			flex: 1,
			justifyContent: "center",
			padding: 16,
		},
	});
