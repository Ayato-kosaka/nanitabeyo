/*
店舗詳細（`app/[locale]/restaurant/[restaurantId].tsx` の中身）を描く。アプリで唯一の店舗詳細。

#2194 【設計】上から «見て決める → 行けるか確かめる → 行く» の順に並べる。

  写真・動画 → 店名・評価 →（空席）→ 営業時間 → 住所と地図 → 電話・SNS
  →（お知らせ）→（クーポン）→（メニュー）→（お店の動画）→ みんなの投稿 →（紹介）→ この情報が違う
  下に固定: 予約する / 電話する / 経路を見る のどれか 1 つ

（ ）は追加区画（`features/restaurant/slots.ts`）。データを持たない区画は見出しごと出さない。

⚠️ 出してはいけないもの（どれも一度出して、戻している）
- 入札のボタン・タブ・金額（#1411。決済が無いので押しても何も起きない）
- «写真・動画を投稿» / レビューを書くボタン（#1629。投稿は «食べたを記録» に 1 本化した）
- «営業中»（#1666。判定が日本時間に固定なので、海外の店では嘘になる）
- レビュー 0 件の星・«未評価»（#1667。最低評価と見分けが付かない）

⚠️ この画面に BlurModal / 手動 zIndex を戻さないこと。`Portal.Host` は `<Stack>` を包んでいるので、
オーバーレイを開いたまま push すると遷移先が下に潜る（#1364。`__tests__/loginEntryPoints.test.tsx` が固定）。

⚠️ ここで API を呼ばないこと（理由は `features/restaurant/hooks/useRestaurantOpeningHours.ts` の冒頭）。
*/

import React, { useCallback, useMemo, useState } from "react";
import { Platform, StyleSheet, Text, TouchableOpacity, View } from "react-native";
import * as Clipboard from "expo-clipboard";
import * as Linking from "expo-linking";
import { useRouter } from "expo-router";
import { MessageSquareWarning } from "lucide-react-native";
import { shallow } from "zustand/shallow";
import Stars from "@/components/Stars";
import { useSnackbar } from "@/contexts/SnackbarProvider";
import { useAppTheme, useThemedStyles } from "@/contexts/ThemeProvider";
import type { Palette } from "@/constants/Palette";
import { RestaurantReviewsTab } from "@/features/map/components/tabs/RestaurantReviewsTab";
import { mapReviewsKey } from "@/features/map/constants";
import { useMapsEmbedModal } from "@/features/maps/hooks/useMapsEmbedModal";
import { ReportRestaurantSheet } from "@/features/restaurant/components/ReportRestaurantSheet";
import { RestaurantAccess } from "@/features/restaurant/components/RestaurantAccess";
import { RestaurantClosedNotice } from "@/features/restaurant/components/RestaurantClosedNotice";
import { RestaurantContact } from "@/features/restaurant/components/RestaurantContact";
import { RestaurantFooter } from "@/features/restaurant/components/RestaurantFooter";
import {
	RESTAURANT_HERO_LIMIT,
	RestaurantHero,
	type RestaurantHeroMedia,
} from "@/features/restaurant/components/RestaurantHero";
import { RestaurantOpeningHours } from "@/features/restaurant/components/RestaurantOpeningHours";
import { buildDirectionsUrl } from "@/features/restaurant/lib/directionsUrl";
import { buildTelUrl } from "@/features/restaurant/lib/telUrl";
import { localeTextProps, withWritingDirection } from "@/features/restaurant/lib/writingDirection";
import type { RestaurantDetailSlots } from "@/features/restaurant/slots";
import type { RestaurantProfileState } from "@/features/restaurant/hooks/useRestaurantProfile";
import { useHaptics } from "@/hooks/useHaptics";
import { useLocale } from "@/hooks/useLocale";
import { useLogger } from "@/hooks/useLogger";
import { getGoogleMapsLink } from "@/lib/googlePlaces";
import i18n from "@/lib/i18n";
import { openExternalUrl } from "@/lib/openExternalUrl";
import { isRtlLocale } from "@/lib/rtlLocales";
import { selectEntryByMediaId, selectIdsByKey, useDishMediaEntriesStore } from "@/stores/useDishMediaEntriesStore";
import type { RestaurantEntry } from "@/stores/useRestaurantStore";
import type { GetRestaurantOpeningHoursResponse, GetRestaurantProfileResponse } from "@shared/api/v1/res";
import type { StoreAction } from "@shared/contracts/analytics";

type SelectedRestaurantDetailsProps = {
	// #644 【設計】レストランエントリ（restaurant + meta 情報）
	restaurantEntry: RestaurantEntry;
	/** #1666 営業時間。以下 3 つは画面（ルート）が取ってきて渡す */
	openingHours?: GetRestaurantOpeningHoursResponse | null;
	/** #2194 電話・SNS */
	profile?: RestaurantProfileState;
	/** #2194 地図の URL。`undefined` は読み込み中、`null` は出せない */
	mapUrl?: string | null;
	/** #2194 予約・メニュー・クーポン・写真集の追加区画 */
	slots?: RestaurantDetailSlots;
	/** #2194 地図・電話・サイトを開いた。店の分析へ送るのは画面（ルート） */
	onStoreAction?: (action: StoreAction) => void;
};

const NO_PROFILE: RestaurantProfileState = { profile: null, isSettled: true };
const NO_SLOTS: RestaurantDetailSlots = {};

export function SelectedRestaurantDetails({
	restaurantEntry,
	openingHours = null,
	profile: { profile, isSettled } = NO_PROFILE,
	mapUrl = null,
	slots = NO_SLOTS,
	onStoreAction,
}: SelectedRestaurantDetailsProps) {
	const { colors } = useAppTheme();
	const styles = useThemedStyles(createStyles);
	const { lightImpact } = useHaptics();
	const { logFrontendEvent } = useLogger();
	const router = useRouter();
	const { locale } = useLocale();
	const { showSnackbar } = useSnackbar();
	const { showMapsEmbedModal } = useMapsEmbedModal();
	const { restaurant, meta } = restaurantEntry;

	// #1933 «この情報が違う» の報告シート。
	// ⚠️ 報告しても店の表示は変えない（運営が確かめてから直す）。ここで先読みの更新を入れないこと
	const [reportVisible, setReportVisible] = useState(false);
	const handleOpenReport = useCallback(() => {
		lightImpact();
		setReportVisible(true);
	}, [lightImpact]);

	/** この画面から外へ出る操作の記録。予約の前段（電話・経路）がどれだけ使われたかを見る */
	const logAction = useCallback(
		(action: string, detail?: Record<string, string>) => {
			logFrontendEvent({
				event_name: "restaurant_detail_action",
				error_level: "log",
				payload: { restaurant_id: restaurant.id, action, ...detail },
			});
		},
		[logFrontendEvent, restaurant.id],
	);

	const handleOpenGoogleMaps = useCallback(async () => {
		lightImpact();
		logFrontendEvent({
			event_name: "restaurant_google_maps_clicked",
			error_level: "log",
			payload: { restaurant_id: restaurant.id, google_place_id: restaurant.google_place_id },
		});

		try {
			const { mapUrl: externalUrl, canOpen } = await getGoogleMapsLink(restaurant);
			// #1121 Web の別タブ起動は openExternalUrl へ寄せた。
			// canOpen（Linking.canOpenURL）はネイティブのハンドラ有無の判定なので Web では見ない
			if (Platform.OS !== "web" && !canOpen) {
				showSnackbar(i18n.t("DishMediaContent.errors.mapOpenFailed"));
				return;
			}
			onStoreAction?.("map_open");
			if (!restaurant.google_place_id) {
				await openExternalUrl(externalUrl);
				return;
			}
			// #843 まずアプリ内の地図を出す。埋め込みが使えなければ、この hook が外部ブラウザへ倒す
			showMapsEmbedModal({
				mode: "place",
				q: `place_id:${restaurant.google_place_id}`,
				hl: locale.split("-")[0],
				title: restaurant.name,
				externalUrl,
				source: "restaurant_detail",
			});
		} catch (error) {
			showSnackbar(i18n.t("DishMediaContent.errors.mapOpenFailed"));
			logFrontendEvent({
				event_name: "restaurant_google_maps_open_failed",
				error_level: "error",
				payload: {
					restaurant_id: restaurant.id,
					google_place_id: restaurant.google_place_id,
					error: error instanceof Error ? error.message : "Unknown error",
				},
			});
		}
	}, [lightImpact, locale, logFrontendEvent, onStoreAction, restaurant, showMapsEmbedModal, showSnackbar]);

	const handleOpenDirections = useCallback(async () => {
		lightImpact();
		logAction("directions");
		onStoreAction?.("map_open");
		try {
			await openExternalUrl(buildDirectionsUrl(restaurant));
		} catch {
			showSnackbar(i18n.t("DishMediaContent.errors.mapOpenFailed"));
		}
	}, [lightImpact, logAction, onStoreAction, restaurant, showSnackbar]);

	const address = profile?.address ?? restaurant.address ?? null;
	const handleCopyAddress = useCallback(async () => {
		if (!address) return;
		lightImpact();
		logAction("copy_address");
		await Clipboard.setStringAsync(address);
		showSnackbar(i18n.t("Restaurant.detail.access.copied"));
	}, [address, lightImpact, logAction, showSnackbar]);

	const phone = profile?.phone ?? null;
	const handleCall = useCallback(async () => {
		if (!phone) return;
		lightImpact();
		logAction("call");
		onStoreAction?.("phone_call");
		try {
			await Linking.openURL(buildTelUrl(phone.e164));
		} catch {
			// 電話を持たない端末（タブレットなど）では発信できない。番号だけでも持ち帰れるようにする
			await Clipboard.setStringAsync(phone.display);
			showSnackbar(i18n.t("Restaurant.detail.contact.callUnavailable"));
		}
	}, [lightImpact, logAction, onStoreAction, phone, showSnackbar]);

	const handleOpenSocial = useCallback(
		async (link: GetRestaurantProfileResponse["links"][number]) => {
			lightImpact();
			logAction("social", { kind: link.kind });
			onStoreAction?.("site_open");
			try {
				await openExternalUrl(link.url);
			} catch {
				showSnackbar(i18n.t("Common.errors.unexpected"));
			}
		},
		[lightImpact, logAction, onStoreAction, showSnackbar],
	);

	/*
	#1629【オーナー確定】一覧を押したら «その投稿を見る»（フィード）へ行く。
	行き先は一覧と同じストアキー（`mapReviewsKey`）を使うので、取得は 1 回も増えない。
	開始位置は index で渡す（渡さないと、どれを押しても 1 件目が開く）。
	*/
	const handleDishMediaPress = useCallback(
		(index: number, dishMediaId: string) => {
			lightImpact();
			logFrontendEvent({
				event_name: "restaurant_detail_feed_navigate",
				error_level: "log",
				payload: { restaurant_id: restaurant.id, dish_media_id: dishMediaId, index },
			});
			router.push({
				pathname: "/[locale]/restaurant/[restaurantId]/feed",
				params: { locale, restaurantId: restaurant.id, initialIndex: String(index) },
			});
		},
		[lightImpact, logFrontendEvent, router, locale, restaurant.id],
	);

	const { media, isMediaLoading } = useHeroMedia({
		restaurant,
		photos: slots.photos,
		onOpenPost: handleDishMediaPress,
	});

	const hasPhone = phone !== null;
	// #2194 閉店した店舗では、営業時間・電話・下の主ボタン（予約・電話・経路）を出さない
	const isClosed = profile?.isClosed === true;
	const isDirectionsPrimary = isClosed || (!slots.reservation && isSettled && !hasPhone);

	const header = (
		<View>
			<RestaurantHero restaurantName={restaurant.name} media={media} isLoading={isMediaLoading} />

			<View style={styles.summary}>
				<Text {...localeTextProps(locale, styles.name)} accessibilityRole="header" testID="restaurant-detail-name">
					{restaurant.name}
				</Text>
				{/* #1667 レビュー 0 件のときは何も出さない（«未評価» とも書かない） */}
				{meta.reviewCount > 0 && (
					<View style={styles.rating}>
						{/* 星は左から塗る絵なので、右から左の言語でも向きを変えない */}
						<View {...withWritingDirection("ltr", styles.stars)}>
							<Stars rating={meta.averageRating} size={14} />
						</View>
						<Text testID="restaurant-detail-rating-value" style={styles.ratingValue}>
							{meta.averageRating}
						</Text>
						<Text testID="restaurant-detail-review-count" style={styles.reviewCount}>
							({meta.reviewCount})
						</Text>
					</View>
				)}
				{isClosed ? null : slots.reward}
				{isClosed ? null : slots.availability}
			</View>

			{isClosed ? <RestaurantClosedNotice /> : <RestaurantOpeningHours hours={openingHours} />}
			<RestaurantAccess
				restaurantName={restaurant.name}
				address={address}
				mapUrl={mapUrl}
				onCopyAddress={handleCopyAddress}
				onOpenMap={handleOpenGoogleMaps}
				onOpenDirections={isDirectionsPrimary ? undefined : handleOpenDirections}
			/>
			<RestaurantContact
				restaurantName={restaurant.name}
				profile={profile}
				onCall={handleCall}
				onOpenLink={handleOpenSocial}
			/>
			{slots.news}
			{slots.coupons}
			{slots.menu}
			{slots.videos}

			<Text style={styles.postsTitle} accessibilityRole="header">
				{i18n.t("Restaurant.everybodyPostsTitle")}
			</Text>
		</View>
	);

	const footer = (
		<View>
			{slots.about}
			{isClosed ? null : slots.support}
			{/* #1933 «押せない説明文と同じ見た目» にしない。アイコン + 下線 + 44 の高さで «押せる» を出す */}
			<TouchableOpacity
				style={styles.reportEntry}
				onPress={handleOpenReport}
				accessibilityRole="button"
				accessibilityLabel={i18n.t("Restaurant.report.accessibility.open", { name: restaurant.name })}
				testID="restaurant-detail-report-button">
				<MessageSquareWarning size={14} color={colors.textSecondary} />
				<Text style={styles.reportEntryLabel}>{i18n.t("Restaurant.report.action")}</Text>
			</TouchableOpacity>
		</View>
	);

	return (
		// アプリ全体はまだ右から左の並びに対応していない（`lib/rtlLocales.ts`）。この画面の中だけ向きを合わせる
		<View {...withWritingDirection(isRtlLocale(locale) ? "rtl" : "ltr", styles.container)}>
			<RestaurantReviewsTab
				restaurantId={restaurant.id}
				onItemPress={handleDishMediaPress}
				listHeader={header}
				listFooter={footer}
			/>
			{isClosed ? null : (
				<RestaurantFooter
					reservation={slots.reservation ?? null}
					hasPhone={hasPhone}
					isSettled={isSettled}
					onCall={handleCall}
					onOpenDirections={handleOpenDirections}
				/>
			)}
			{/* #1933 閉じたら unmount する（残すと、前回の選択が次に開いたときに出て誤送信になる） */}
			{reportVisible ? (
				<ReportRestaurantSheet
					visible
					restaurantId={restaurant.id}
					restaurantName={restaurant.name}
					onClose={() => setReportVisible(false)}
				/>
			) : null}
		</View>
	);
}

/**
 * 上部に並べる絵。店が公開した写真 → みんなの投稿 → 店の画像（どちらも無いときだけ）。
 *
 * 投稿は下の一覧が読み込むものをそのまま使う（ここでは取得しない）。
 */
function useHeroMedia({
	restaurant,
	photos,
	onOpenPost,
}: {
	restaurant: RestaurantEntry["restaurant"];
	photos: RestaurantDetailSlots["photos"];
	onOpenPost: (index: number, dishMediaId: string) => void;
}): { media: RestaurantHeroMedia[]; isMediaLoading: boolean } {
	const { ids, hasFetchedInitial, error } = useDishMediaEntriesStore(
		selectIdsByKey(mapReviewsKey(restaurant.id), "dish_media"),
		shallow,
	);
	const storeImageUrl = restaurant.imageUrls?.md;

	return useMemo(() => {
		const media: RestaurantHeroMedia[] = [...(photos ?? [])];
		ids.slice(0, RESTAURANT_HERO_LIMIT).forEach((id, index) => {
			const post = selectEntryByMediaId(id)(useDishMediaEntriesStore.getState())?.dish_media;
			const isVideo = post?.media_type === "video";
			// サムネイルは 256px しかないので、写真は元の大きさを使う
			const imageUrl = isVideo ? post?.thumbnailImageUrl : (post?.mediaUrl ?? post?.thumbnailImageUrl);
			if (imageUrl) media.push({ id, imageUrl, isVideo, onPress: () => onOpenPost(index, id) });
		});

		const isMediaLoading = media.length === 0 && !hasFetchedInitial && !error;
		if (media.length === 0 && !isMediaLoading && storeImageUrl) {
			media.push({ id: `${restaurant.id}-image`, imageUrl: storeImageUrl, isVideo: false });
		}
		return { media: media.slice(0, RESTAURANT_HERO_LIMIT), isMediaLoading };
	}, [photos, ids, hasFetchedInitial, error, storeImageUrl, restaurant.id, onOpenPost]);
}

const createStyles = (c: Palette) =>
	StyleSheet.create({
		container: { flex: 1, backgroundColor: c.surface },
		summary: { paddingHorizontal: 16, paddingTop: 16, paddingBottom: 12, gap: 6 },
		name: { fontSize: 20, lineHeight: 28, fontWeight: "700", color: c.textPrimaryAlt },
		rating: { flexDirection: "row", alignItems: "center", gap: 6 },
		// Stars が右に持つ余白を打ち消し、間隔は行の gap だけにする（右から左の言語で左右が入れ替わるため）
		stars: { marginRight: -8 },
		ratingValue: { fontSize: 14, fontWeight: "700", color: c.textPrimaryAlt },
		reviewCount: { fontSize: 13, color: c.textSecondary },
		postsTitle: {
			marginHorizontal: 16,
			paddingTop: 16,
			paddingBottom: 12,
			borderTopWidth: 1,
			borderTopColor: c.borderMuted,
			fontSize: 15,
			fontWeight: "700",
			color: c.textPrimaryAlt,
		},
		reportEntry: {
			flexDirection: "row",
			alignItems: "center",
			justifyContent: "center",
			gap: 6,
			minHeight: 44,
			marginTop: 16,
		},
		reportEntryLabel: { fontSize: 13, color: c.textSecondary, textDecorationLine: "underline" },
	});
