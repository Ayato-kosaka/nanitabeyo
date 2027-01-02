/*
店舗詳細（`app/[locale]/restaurant/[restaurantId].tsx` の中身）を描く。アプリで唯一の店舗詳細。

#2404 【設計】主役は料理の写真。店の情報を小さくまとめ、最初の画面に料理の写真の 1 段目の全体を入れる。

  店: 料理のサムネイル・店名・評価・小さい操作 1 つ → クーポンの券 → 営業時間と「店舗情報」
  この店の料理: 絞り込み → 3 列の一覧 → 価格の一覧 → 情報の誤りを報告
  下に固定: 予約する / Google マップで開く のどちらか 1 つ

店が登録した料理とお客様の投稿を、料理ごとに 1 枚にまとめる（以前は «メニュー» «お店の動画» «みんなの投稿» の 3 区画だった）。
住所・電話・SNS・お知らせ・外観と内観は「店舗情報」を押した後に出す。データを持たない項目は見出しごと出さない。

⚠️ 出してはいけないもの（どれも一度出して、戻している）
- 店内・外観の写真を先頭に大きく置くこと（料理のアプリである。必要な人は「店舗情報」から見る）
- 予約の操作を 2 つ以上並べること（人数と時刻は予約の画面で選ぶ）
- 入札のボタン・タブ・金額（#1411。決済が無いので押しても何も起きない）
- «写真・動画を投稿» / レビューを書くボタン（#1629。投稿は «食べたを記録» に 1 本化した）
- «営業中»（#1666。判定が日本時間に固定なので、海外の店では嘘になる）
- レビュー 0 件の星・«未評価»（#1667。最低評価と見分けが付かない）
- 取得できなかったことを示さない空白（料理・クーポンが無い店に見える。理由と «再試行» を出す）

⚠️ この画面に BlurModal / 手動 zIndex を戻さないこと。`Portal.Host` は `<Stack>` を包んでいるので、
オーバーレイを開いたまま push すると遷移先が下に潜る（#1364。`__tests__/loginEntryPoints.test.tsx` が固定）。

⚠️ ここで API を呼ばないこと（理由は `features/restaurant/hooks/useRestaurantOpeningHours.ts` の冒頭）。
*/

import type { GetRestaurantOpeningHoursResponse, GetRestaurantProfileResponse } from "@shared/api/v1/res";
import type { StoreAction } from "@shared/contracts/analytics";
import type { DishCardSummary, RestaurantDishes } from "@shared/contracts/dishes";
import type { DishFilter, GuestDish } from "@shared/domain/dishCards";
import * as Clipboard from "expo-clipboard";
import * as Linking from "expo-linking";
import { useRouter } from "expo-router";
import { MapPin, MessageSquareWarning, Phone, RotateCw, Star, Utensils } from "lucide-react-native";
import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Platform, Pressable, StyleSheet, Text, TouchableOpacity, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { BalancedText, ProseText } from "@/components/BalancedText";
import { GridList } from "@/components/collapsible-tabs/GridList";
import { EmptyState } from "@/components/EmptyState";
import { ForwardIcon } from "@/components/ForwardIcon";
import { RestaurantAvatar } from "@/components/RestaurantAvatar";
import { SkeletonShimmer } from "@/components/SkeletonShimmer";
import { SmallButton } from "@/components/SmallButton";
import Stars from "@/components/Stars";
import { FixedColors, type Palette } from "@/constants/Palette";
import { useSnackbar } from "@/contexts/SnackbarProvider";
import { useAppTheme, useThemedStyles } from "@/contexts/ThemeProvider";
import { CouponTicket } from "@/features/booking/components/CouponTicket";
import { SecondaryButton } from "@/features/booking/components/parts";
import { SubmitButton } from "@/features/booking/components/SubmitButton";
import type { Loaded } from "@/features/booking/hooks/useLoad";
import { couponHeadline, couponNotes } from "@/features/booking/lib/coupon";
import { useBookingFormat } from "@/features/booking/lib/format";
import { loadProblem } from "@/features/booking/lib/problem";
import { useMapsEmbedModal } from "@/features/maps/hooks/useMapsEmbedModal";
import { CouponSheet } from "@/features/restaurant/components/CouponSheet";
import { DishDetailSheet } from "@/features/restaurant/components/DishDetailSheet";
import { ReportRestaurantSheet } from "@/features/restaurant/components/ReportRestaurantSheet";
import { RestaurantClosedNotice } from "@/features/restaurant/components/RestaurantClosedNotice";
import { DishesHeading, DishFilters, DishTile, PriceList } from "@/features/restaurant/components/RestaurantDishes";
import { OsmCopyright, RestaurantOpeningHours } from "@/features/restaurant/components/RestaurantOpeningHours";
import { hasStoreInfo, StoreInfoSheet } from "@/features/restaurant/components/StoreInfoSheet";
import { countDishes, filterDishes } from "@/features/restaurant/lib/dishes";
import { buildTelUrl } from "@/features/restaurant/lib/telUrl";
import { localeTextProps, withWritingDirection } from "@/features/restaurant/lib/writingDirection";
import { EMPTY_STORE_PAGE, type StorePage } from "@/features/restaurant/storePage";
import { useContentWidth } from "@/hooks/useContentWidth";
import { useHaptics } from "@/hooks/useHaptics";
import { useLocale } from "@/hooks/useLocale";
import { useLogger } from "@/hooks/useLogger";
import { getGoogleMapsLink } from "@/lib/googlePlaces";
import i18n from "@/lib/i18n";
import { openExternalUrl } from "@/lib/openExternalUrl";
import { isRtlLocale } from "@/lib/rtlLocales";
import type { RestaurantEntry } from "@/stores/useRestaurantStore";

type SelectedRestaurantDetailsProps = {
	// #644 【設計】レストランエントリ（restaurant + meta 情報）
	restaurantEntry: RestaurantEntry;
	/** #2404 この店の料理。以下は画面（ルート）が取ってきて渡す */
	dishes: Loaded<RestaurantDishes>;
	/** #1666 営業時間 */
	openingHours?: GetRestaurantOpeningHoursResponse | null;
	/** #2194 住所・電話・SNS と、閉店しているか */
	profile?: GetRestaurantProfileResponse | null;
	/** #2194 店が登録した内容と、予約の受付の状況 */
	page?: StorePage;
	/** 主な操作とクーポンの有無がまだ分からない */
	isPending?: boolean;
	/** 店の情報のうち、取得できなかったものがある */
	hasFailed?: boolean;
	/** 取得できなかったものを、もう一度取得する */
	onRetry?: () => void;
	/** #2194 どの投稿を見て来たか。予約へ引き継ぐ */
	fromPostId?: string | null;
	/** #2194 地図・電話・サイトを開いた。店の分析へ送るのは画面（ルート） */
	onStoreAction?: (action: StoreAction) => void;
};

type Sheet = "info" | "coupons" | "report";

const COLUMNS = 3;
const PADDING = 16;
const AVATAR = 60;
const AVATAR_RADIUS = 16;
/** 一覧の 1 枚の縦横比 */
const TILE_RATIO = 9 / 16;
/** これより狭い端末では、評価の星を 1 つにして、店の情報の行を増やさない */
const NARROW = 375;

export function SelectedRestaurantDetails({
	restaurantEntry,
	dishes,
	openingHours = null,
	profile = null,
	page = EMPTY_STORE_PAGE,
	isPending = false,
	hasFailed = false,
	onRetry,
	fromPostId = null,
	onStoreAction,
}: SelectedRestaurantDetailsProps) {
	const { colors } = useAppTheme();
	const styles = useThemedStyles(createStyles);
	const contentWidth = useContentWidth();
	const insets = useSafeAreaInsets();
	const { lightImpact } = useHaptics();
	const { logFrontendEvent } = useLogger();
	const router = useRouter();
	const { locale } = useLocale();
	const format = useBookingFormat();
	const { showSnackbar } = useSnackbar();
	const { showMapsEmbedModal } = useMapsEmbedModal();
	const { restaurant, meta } = restaurantEntry;

	// #1933 誤りの報告もここに含む。報告しても店の表示は変えない（運営が確かめてから直す）
	const [sheet, setSheet] = useState<Sheet | null>(null);
	const closeSheet = useCallback(() => setSheet(null), []);
	/** 「価格の一覧」で選んだ料理。詳しい内容のシートを開く */
	const [chosenDish, setChosenDish] = useState<GuestDish | null>(null);
	const openSheet = (next: Sheet) => {
		lightImpact();
		setSheet(next);
	};

	/** この画面での操作の記録 */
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

	const phone = profile?.phone ?? null;
	const handleCall = async () => {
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
	};

	const handleOpenSocial = async (link: GetRestaurantProfileResponse["links"][number]) => {
		logAction("social", { kind: link.kind });
		onStoreAction?.("site_open");
		try {
			await openExternalUrl(link.url);
		} catch {
			showSnackbar(i18n.t("Common.errors.unexpected"));
		}
	};

	const params = { locale, restaurantId: restaurant.id };
	const handleReserve = () => {
		lightImpact();
		logAction("reserve");
		router.push({
			pathname: "/[locale]/restaurant/[restaurantId]/reserve",
			params: {
				...params,
				date: page.firstOpen?.date,
				party: page.firstOpen?.partySize.toString(),
				post: fromPostId ?? undefined,
			},
		});
	};
	const handleOpenPhoto = (index: number) => {
		closeSheet();
		logAction("photos");
		router.push({
			pathname: "/[locale]/restaurant/[restaurantId]/photos",
			params: { ...params, initialIndex: String(index) },
		});
	};
	const handleRecordEaten = () => {
		logAction("record_eaten");
		router.push({ pathname: "/[locale]/restaurant/[restaurantId]/review", params });
	};

	// #1629【オーナー確定】一覧を押したら «その投稿を見る»（縦の再生画面）へ行く
	const handleOpenDish = useCallback(
		(card: DishCardSummary, index: number) => {
			logFrontendEvent({
				event_name: "restaurant_detail_feed_navigate",
				error_level: "log",
				payload: { restaurant_id: restaurant.id, dish_media_id: card.cover.dishMediaId, index },
			});
			router.push({
				pathname: "/[locale]/restaurant/[restaurantId]/feed",
				params: { locale, restaurantId: restaurant.id, card: card.id },
			});
		},
		[logFrontendEvent, router, locale, restaurant.id],
	);

	const handleOpenDishDetail = (dish: GuestDish) => {
		lightImpact();
		logAction("dish_detail");
		setChosenDish(dish);
	};

	const isClosed = profile?.isClosed === true;
	const { canReserve, closedReason, coupons, today } = page;

	const { data, error } = dishes;
	const [chosen, setChosen] = useState<DishFilter | null>(null);
	// 取り直した結果、選んでいた絞り込みが無くなることがある
	const filter = chosen && data?.filters.includes(chosen) ? chosen : null;
	const shown = useMemo(() => (data ? filterDishes(data, filter) : null), [data, filter]);
	// 閉店した店では、注文できない料理の価格を出さない
	const priceList = (!isClosed && shown?.priceList) || [];
	const count = data ? (isClosed ? data.cards.length : countDishes(data)) : null;

	const [isRefreshing, setIsRefreshing] = useState(false);
	useEffect(() => setIsRefreshing(false), [data, error]);
	const handleRefresh = () => {
		setIsRefreshing(true);
		dishes.reload();
		onRetry?.();
	};

	const info = {
		address: profile?.address ?? restaurant.address ?? null,
		phone,
		links: profile?.links ?? [],
		news: page.news,
		photos: page.photos,
	};
	const isNarrow = contentWidth < NARROW;

	const mapButton = (
		<SmallButton
			icon={MapPin}
			label={i18n.t("Restaurant.detail.googleMaps")}
			accessibilityLabel={i18n.t("Restaurant.detail.openInGoogleMaps")}
			onPress={handleOpenGoogleMaps}
			testID="restaurant-detail-google-maps-button"
		/>
	);
	// 予約を受け付ける店では地図、それ以外では電話。電話で予約する店では、営業時間の下の行に番号と一緒に出す
	const smallButton = isPending ? null : canReserve ? (
		mapButton
	) : phone && !closedReason && !isClosed ? (
		<SmallButton
			icon={Phone}
			label={i18n.t("Restaurant.detail.contact.call")}
			accessibilityLabel={i18n.t("Restaurant.detail.contact.callNumber", { number: phone.display })}
			onPress={handleCall}
			testID="restaurant-detail-call-button"
		/>
	) : null;

	const reportLink = (
		// #1933 «押せない説明文と同じ見た目» にしない。アイコン + 下線 + 44 の高さで «押せる» を出す
		<TouchableOpacity
			style={styles.report}
			onPress={() => openSheet("report")}
			accessibilityRole="button"
			accessibilityLabel={i18n.t("Restaurant.report.accessibility.open", { name: restaurant.name })}
			testID="restaurant-detail-report-button">
			<MessageSquareWarning size={14} color={colors.textSecondary} />
			<Text style={styles.reportLabel}>{i18n.t("Restaurant.report.action")}</Text>
		</TouchableOpacity>
	);

	const coupon = coupons[0];
	const couponTexts = coupon && {
		headline: couponHeadline(coupon, format),
		notes: couponNotes(coupon, format, today),
		more: coupons.length > 1 ? i18n.t("Restaurant.detail.moreBenefits", { n: coupons.length - 1 }) : undefined,
	};

	const header = (
		<View>
			<View style={[styles.store, isNarrow && styles.storeNarrow, isPending && styles.storePending]}>
				<View style={styles.summary}>
					{dishes.isLoading ? (
						<SkeletonShimmer width={AVATAR} height={AVATAR} borderRadius={AVATAR_RADIUS} />
					) : (
						<RestaurantAvatar
							testID="restaurant-detail-avatar"
							// 料理の写真を使う。料理が無い店だけ、店の画像を使う。#1780 どちらも無い店でも空の枠にしない
							uri={data?.cards[0]?.cover.thumbnailUrl ?? restaurant.imageUrls?.md}
							style={styles.avatar}
							iconSize={28}
							accessibilityLabel={restaurant.name}
						/>
					)}
					<View style={styles.nameColumn}>
						<BalancedText
							{...localeTextProps(locale, [styles.name, isNarrow && styles.nameNarrow])}
							accessibilityRole="header"
							testID="restaurant-detail-name">
							{restaurant.name}
						</BalancedText>
						{/* #1667 レビュー 0 件のときは何も出さない（«未評価» とも書かない） */}
						{meta.reviewCount > 0 || smallButton ? (
							<View style={styles.ratingRow}>
								{meta.reviewCount > 0 ? (
									<View style={styles.rating}>
										{isNarrow ? (
											<Star size={13} color={FixedColors.ratingActive} fill={FixedColors.ratingActive} />
										) : (
											// 星は左から塗る絵なので、右から左の言語でも向きを変えない
											<View {...withWritingDirection("ltr", styles.stars)}>
												<Stars rating={meta.averageRating} size={13} />
											</View>
										)}
										<Text testID="restaurant-detail-rating-value" style={styles.ratingValue}>
											{meta.averageRating}
										</Text>
										<Text testID="restaurant-detail-review-count" style={styles.reviewCount}>
											({meta.reviewCount})
										</Text>
									</View>
								) : null}
								{smallButton}
							</View>
						) : null}
					</View>
				</View>

				{hasFailed && !isPending ? (
					<View style={styles.failure} testID="restaurant-detail-load-failure">
						<ProseText {...localeTextProps(locale, styles.failureText)} accessibilityRole="alert">
							{i18n.t("Restaurant.detail.loadFailed.info")}
						</ProseText>
						<SmallButton
							icon={RotateCw}
							label={i18n.t("Common.retry")}
							onPress={() => {
								lightImpact();
								onRetry?.();
							}}
							testID="restaurant-detail-load-retry"
						/>
					</View>
				) : null}

				{isPending ? null : isClosed ? (
					<View>
						<RestaurantClosedNotice />
						{reportLink}
					</View>
				) : (
					<View>
						{couponTexts ? (
							<Pressable
								style={({ pressed }) => [styles.coupon, isNarrow && styles.couponNarrow, pressed && styles.pressed]}
								onPress={() => {
									logAction("coupon");
									openSheet("coupons");
								}}
								accessibilityRole="button"
								accessibilityLabel={[
									i18n.t("Booking.coupon.title"),
									couponTexts.headline,
									...couponTexts.notes,
									couponTexts.more,
								]
									.filter(Boolean)
									.join(" ")}
								testID="restaurant-detail-coupon">
								<CouponTicket {...couponTexts} />
							</Pressable>
						) : null}
						<RestaurantOpeningHours
							hours={openingHours}
							timeZone={page.timeZone}
							isNarrow={isNarrow}
							aside={
								hasStoreInfo(info) ? (
									<Pressable
										style={({ pressed }) => [styles.infoLink, pressed && styles.pressed]}
										onPress={() => {
											logAction("store_info");
											openSheet("info");
										}}
										accessibilityRole="button"
										testID="restaurant-detail-info">
										<Text style={[styles.infoLabel, isNarrow && styles.infoLabelNarrow]}>
											{i18n.t("Restaurant.detail.info.title")}
										</Text>
										<ForwardIcon size={16} color={colors.textSecondary} />
									</Pressable>
								) : null
							}
						/>
						{closedReason ? (
							<View style={styles.bookingClosed}>
								{/* 「予約する」の代わり。電話番号の無い店では、理由だけを示す */}
								{phone ? (
									<Pressable
										style={({ pressed }) => [styles.call, pressed && styles.pressed]}
										onPress={handleCall}
										accessibilityRole="button"
										accessibilityLabel={`${i18n.t("Booking.callToBook")} ${phone.display}`}
										testID="restaurant-detail-call">
										<Phone size={16} color={colors.textSecondary} />
										<Text {...localeTextProps(locale, styles.callLabel)}>{i18n.t("Booking.callToBook")}</Text>
										<Text style={styles.callNumber}>{phone.display}</Text>
										<ForwardIcon size={16} color={colors.textSecondary} />
									</Pressable>
								) : null}
								<ProseText {...localeTextProps(locale, styles.closedReason)} testID="restaurant-detail-booking-closed">
									{closedReason}
								</ProseText>
							</View>
						) : null}
					</View>
				)}
			</View>

			<View style={[styles.divider, isNarrow && styles.dividerNarrow]} />
			<DishesHeading count={isPending ? null : count} />
			{/* 閉店した店では価格の一覧を出さないため、絞り込むと 1 件も残らないことがある */}
			{!isPending && !isClosed && data && data.filters.length > 0 ? (
				<DishFilters filters={data.filters} selected={filter} onSelect={setChosen} />
			) : null}
		</View>
	);

	const isLoading = isPending || dishes.isLoading;
	const tileWidth = (contentWidth - PADDING * 2 - (COLUMNS - 1)) / COLUMNS;
	const empty = isLoading ? (
		<View style={[styles.gridRow, styles.skeleton]} testID="restaurant-dishes-loading">
			{Array.from({ length: COLUMNS }, (_, index) => (
				<SkeletonShimmer key={index} width={tileWidth} height={tileWidth / TILE_RATIO} borderRadius={0} />
			))}
		</View>
	) : (
		<View style={styles.state}>
			{error ? (
				<EmptyState
					message={i18n.t("Restaurant.detail.dishes.failed")}
					error={`${i18n.t("Restaurant.detail.dishes.failed")}\n${loadProblem(error)}`}
					onRetry={canReserve ? undefined : dishes.reload}
					testID="restaurant-dishes-error"
				/>
			) : (
				<EmptyState
					icon={<Utensils size={28} color={colors.textTertiary} />}
					message={i18n.t("Restaurant.detail.dishes.empty.title")}
					description={i18n.t("Restaurant.detail.dishes.empty.description")}
					actionLabel={canReserve ? undefined : i18n.t("MyDishes.actions.markAsEaten")}
					onAction={handleRecordEaten}
					testID="restaurant-reviews-empty"
				/>
			)}
			{/* 予約を受け付ける店では「予約する」が主な操作なので、ここは灰色にする */}
			{canReserve ? (
				<SecondaryButton
					label={i18n.t(error ? "Common.retry" : "MyDishes.actions.markAsEaten")}
					onPress={error ? dishes.reload : handleRecordEaten}
					style={styles.stateAction}
					testID={error ? "restaurant-dishes-error-retry" : "restaurant-reviews-empty-action"}
				/>
			) : null}
		</View>
	);

	const footer = (
		<View>
			{isLoading ? null : <PriceList sections={priceList} onPress={handleOpenDishDetail} />}
			{isClosed || isPending ? null : (
				<View style={styles.end}>
					{reportLink}
					<OsmCopyright hours={openingHours} />
				</View>
			)}
		</View>
	);

	return (
		// アプリ全体はまだ右から左の並びに対応していない（`lib/rtlLocales.ts`）。この画面の中だけ向きを合わせる
		<View {...withWritingDirection(isRtlLocale(locale) ? "rtl" : "ltr", styles.container)}>
			<GridList
				standalone
				style={styles.list}
				ListHeaderComponent={header}
				// 料理の写真が無くても、価格の一覧がある店は «まだ無い» ではない
				ListEmptyComponent={priceList.length > 0 && !isLoading ? null : empty}
				ListFooterComponent={footer}
				data={isLoading || !shown ? [] : [...shown.cards]}
				renderItem={({ item, index }) => <DishTile card={item} onPress={() => handleOpenDish(item, index)} />}
				numColumns={COLUMNS}
				columnWrapperStyle={styles.gridRow}
				contentContainerStyle={styles.content}
				onRefresh={handleRefresh}
				refreshing={isRefreshing}
				testID="restaurant-detail-list"
			/>
			<View style={[styles.bar, { paddingBottom: Math.max(insets.bottom, 12) }]} testID="restaurant-detail-footer">
				{/* 決まるまで何も置かない（押した瞬間に別のボタンになるのを防ぐ）。高さは変えない */}
				{isPending ? null : canReserve ? (
					<SubmitButton
						label={i18n.t("Booking.bookTitle")}
						onPress={handleReserve}
						testID="restaurant-detail-reserve-button"
					/>
				) : (
					<SecondaryButton
						icon={MapPin}
						label={i18n.t("Restaurant.detail.openInGoogleMaps")}
						onPress={handleOpenGoogleMaps}
						testID="restaurant-detail-google-maps-button"
					/>
				)}
			</View>
			{/* 閉じたら外す（残すと、前回の選択が次に開いたときに出て誤送信になる） */}
			{sheet === "report" ? (
				<ReportRestaurantSheet
					visible
					restaurantId={restaurant.id}
					restaurantName={restaurant.name}
					isManagedByStore={profile?.isManagedByStore === true}
					onClose={closeSheet}
				/>
			) : null}
			{chosenDish ? <DishDetailSheet dish={chosenDish} onClose={() => setChosenDish(null)} /> : null}
			{sheet === "coupons" ? <CouponSheet coupons={coupons} onClose={closeSheet} /> : null}
			{sheet === "info" ? (
				<StoreInfoSheet
					restaurantName={restaurant.name}
					info={info}
					onCopyAddress={() => logAction("copy_address")}
					onCall={() => {
						// 発信できない端末への案内が、この案内の裏に隠れないように先に閉じる
						closeSheet();
						void handleCall();
					}}
					onOpenLink={handleOpenSocial}
					onOpenPhoto={handleOpenPhoto}
					onClose={closeSheet}
				/>
			) : null}
		</View>
	);
}

const createStyles = (c: Palette) =>
	StyleSheet.create({
		container: { flex: 1, backgroundColor: c.surface },
		list: { flex: 1 },
		content: { paddingBottom: 16 },
		store: { paddingHorizontal: PADDING, paddingTop: 12, paddingBottom: 4 },
		// 高さの低い端末でも、最初の画面に料理の 1 段目の全体を入れる
		storeNarrow: { paddingTop: 10, paddingBottom: 0 },
		storePending: { paddingBottom: 16 },
		summary: { flexDirection: "row", alignItems: "center", gap: 12 },
		avatar: { width: AVATAR, height: AVATAR, borderRadius: AVATAR_RADIUS },
		nameColumn: { flex: 1, gap: 4 },
		name: { fontSize: 18, lineHeight: 25, fontWeight: "700", color: c.textPrimaryAlt },
		nameNarrow: { lineHeight: 24 },
		// 評価と小さい操作。1 行に収まらない言語では、操作を次の行へ送る
		ratingRow: {
			flexDirection: "row",
			flexWrap: "wrap",
			alignItems: "center",
			justifyContent: "space-between",
			gap: 4,
		},
		rating: { flexDirection: "row", alignItems: "center", gap: 6 },
		// Stars が右に持つ余白を打ち消し、間隔は行の gap だけにする（右から左の言語で左右が入れ替わるため）
		stars: { marginRight: -8 },
		ratingValue: { fontSize: 14, lineHeight: 20, fontWeight: "700", color: c.textPrimaryAlt },
		reviewCount: { fontSize: 12, lineHeight: 18, color: c.textSecondary },
		pressed: { opacity: 0.6 },
		failure: { flexDirection: "row", alignItems: "center", gap: 12, paddingTop: 12 },
		failureText: { flex: 1, fontSize: 13, lineHeight: 19, color: c.textPrimaryAlt },
		coupon: { marginTop: 10 },
		couponNarrow: { marginTop: 8 },
		infoLink: { flexDirection: "row", alignItems: "center", gap: 2, minHeight: 44, marginStart: "auto" },
		infoLabel: { fontSize: 13, lineHeight: 18, fontWeight: "500", color: c.textSecondaryStrong },
		infoLabelNarrow: { fontSize: 12 },
		bookingClosed: { paddingBottom: 8 },
		call: { flexDirection: "row", alignItems: "center", gap: 6, minHeight: 44 },
		callLabel: { flex: 1, fontSize: 14, lineHeight: 20, fontWeight: "600", color: c.textPrimaryAlt },
		callNumber: { fontSize: 13, lineHeight: 18, color: c.textSecondaryStrong },
		closedReason: { fontSize: 12, lineHeight: 18, color: c.textSecondary },
		divider: { height: 1, marginBottom: 16, backgroundColor: c.borderMuted },
		dividerNarrow: { marginBottom: 10 },
		// 左右の余白は行に持たせる（一覧全体に付けると、罫線が端まで届かない）
		gridRow: { gap: 1, paddingHorizontal: PADDING },
		skeleton: { flexDirection: "row" },
		state: { paddingVertical: 24 },
		stateAction: { alignSelf: "center", marginTop: 16, paddingHorizontal: 24 },
		end: { paddingTop: 16 },
		report: {
			flexDirection: "row",
			alignItems: "center",
			justifyContent: "center",
			gap: 6,
			minHeight: 44,
		},
		reportLabel: { fontSize: 13, color: c.textSecondary, textDecorationLine: "underline" },
		bar: {
			minHeight: 75,
			paddingHorizontal: PADDING,
			paddingTop: 12,
			borderTopWidth: 1,
			borderTopColor: c.borderMuted,
			backgroundColor: c.surface,
		},
	});
