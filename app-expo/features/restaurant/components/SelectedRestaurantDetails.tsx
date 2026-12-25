/*
店舗詳細（`app/[locale]/restaurant/[restaurantId].tsx` の中身）を描く。アプリで唯一の店舗詳細。

#2235 【設計】主役は料理の写真。店舗のカード 1 枚のすぐ下に料理の格子が来て、最初の画面で料理が見える。

  登録の無い店舗（基本形）
    カード: 料理のサムネイル・店舗名・評価・「Google マップで開く」・営業時間・誤りの報告
    一覧:   みんなの投稿
  内容を登録している店舗（`features/restaurant/storePage.ts`）
    カード: 料理のサムネイル・店舗名・評価・小さな「Google マップ」・クーポン券・営業時間・店舗情報
    一覧:   この店舗の料理（登録した料理と投稿を 1 つにまとめる。`RestaurantDishes.tsx`）
    下端:   予約する

登録の無い店舗では、見出し・線・「準備中」のいずれも加えない。
予約を受け付ける店舗では「予約する」だけを主要な操作とし、地図・店舗情報は無彩色の小さな操作にする。
ネット予約を受け付けていない店舗では、下端の「予約する」が無い代わりに、「電話で予約する」の行と理由が加わる。
クーポンの 2 件目以降と曜日別の営業時間は、押した後に表示する。

⚠️ 表示してはいけないもの
- 店内・外観の写真を先頭に大きく置くこと（料理のアプリである。必要な利用者は「店舗情報」から見る）
- 入札のボタン・タブ・金額（#1411。決済が無いので押しても何も起きない）
- «写真・動画を投稿» / レビューを書くボタン（#1629。投稿は «食べたを記録» に 1 本化した）
- «営業中»（#1666。判定が日本時間に固定なので、海外の店舗では誤りになる）
- レビュー 0 件の星・«未評価»（#1667。最低評価と見分けが付かない）
- 取得できなかったことを示さない空白（予約・クーポンが無い店舗に見える。カードの中に理由と「再試行」を表示する）

⚠️ この画面に BlurModal / 手動 zIndex を戻さないこと。`Portal.Host` は `<Stack>` を包んでいるので、
オーバーレイを開いたまま push すると遷移先が下に潜る（#1364。`__tests__/loginEntryPoints.test.tsx` が固定）。

⚠️ ここで API を呼ばないこと（理由は `features/restaurant/hooks/useRestaurantOpeningHours.ts` の冒頭）。
*/

import type { GetRestaurantOpeningHoursResponse, GetRestaurantProfileResponse } from "@shared/api/v1/res";
import type { StoreAction } from "@shared/contracts/analytics";
import type { PublicMenuItem } from "@shared/domain/menu";
import * as Clipboard from "expo-clipboard";
import * as Linking from "expo-linking";
import { useRouter } from "expo-router";
import { CalendarCheck, MapPin, MessageSquareWarning, Phone, Store, type LucideIcon } from "lucide-react-native";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { Platform, Pressable, StyleSheet, Text, TouchableOpacity, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { shallow } from "zustand/shallow";
import { Card } from "@/components/Card";
import { ForwardIcon } from "@/components/ForwardIcon";
import { PrimaryButton } from "@/components/PrimaryButton";
import { RestaurantAvatar } from "@/components/RestaurantAvatar";
import { RetryButton } from "@/components/RetryButton";
import { SmallButton } from "@/components/SmallButton";
import Stars from "@/components/Stars";
import type { Palette } from "@/constants/Palette";
import { useSnackbar } from "@/contexts/SnackbarProvider";
import { useAppTheme, useThemedStyles } from "@/contexts/ThemeProvider";
import { CouponSheet } from "@/features/booking/components/Coupons";
import { CouponTicket } from "@/features/booking/components/CouponTicket";
import { SubmitButton } from "@/features/booking/components/SubmitButton";
import { couponHeadline, couponNote } from "@/features/booking/lib/coupon";
import { useBookingFormat } from "@/features/booking/lib/format";
import { type DishRows, RestaurantReviewsTab } from "@/features/map/components/tabs/RestaurantReviewsTab";
import { mapReviewsKey } from "@/features/map/constants";
import { useMapsEmbedModal } from "@/features/maps/hooks/useMapsEmbedModal";
import { MenuItemSheet } from "@/features/restaurant/components/MenuItemSheet";
import { ReportRestaurantSheet } from "@/features/restaurant/components/ReportRestaurantSheet";
import { RestaurantClosedNotice } from "@/features/restaurant/components/RestaurantClosedNotice";
import { dishRows } from "@/features/restaurant/components/RestaurantDishes";
import { RestaurantOpeningHours } from "@/features/restaurant/components/RestaurantOpeningHours";
import { StoreInfoSheet } from "@/features/restaurant/components/StoreInfoSheet";
import { buildTelUrl } from "@/features/restaurant/lib/telUrl";
import { localeTextProps, withWritingDirection } from "@/features/restaurant/lib/writingDirection";
import type { StorePage } from "@/features/restaurant/storePage";
import { useHaptics } from "@/hooks/useHaptics";
import { useContentWidth } from "@/hooks/useContentWidth";
import { useLocale } from "@/hooks/useLocale";
import { useLogger } from "@/hooks/useLogger";
import { BalancedText, ProseText } from "@/components/BalancedText";
import { getGoogleMapsLink } from "@/lib/googlePlaces";
import i18n from "@/lib/i18n";
import { openExternalUrl } from "@/lib/openExternalUrl";
import { isRtlLocale } from "@/lib/rtlLocales";
import { selectEntryByMediaId, selectIdsByKey, useDishMediaEntriesStore } from "@/stores/useDishMediaEntriesStore";
import type { RestaurantEntry } from "@/stores/useRestaurantStore";

type SelectedRestaurantDetailsProps = {
	// #644 【設計】レストランエントリ（restaurant + meta 情報）
	restaurantEntry: RestaurantEntry;
	/** #1666 営業時間。以下は画面（ルート）が取ってきて渡す */
	openingHours?: GetRestaurantOpeningHoursResponse | null;
	/** #2194 住所・電話・SNS と、閉店しているか */
	profile?: GetRestaurantProfileResponse | null;
	/** #2235 店舗が登録した内容。店舗側の機能を使っていない店舗では null */
	store?: StorePage | null;
	/** #2235 店舗側の機能を使っているかがまだ分からない */
	isStorePending?: boolean;
	/** #2235 取得できなかった内容。クーポンを含むかどうかで、案内の文を変える */
	failure?: "coupon" | "info" | null;
	/** 取得できなかったものを、もう一度取得する */
	onRetry?: () => void;
	/** #2234 店舗提案でクーポン券を押して来た。そのクーポンを選んだ一覧を開いた状態で始める */
	openCouponId?: string | null;
	/** #2194 地図・電話・サイトを開いた。店舗の分析へ送るのは画面（ルート） */
	onStoreAction?: (action: StoreAction) => void;
};

type Sheet =
	| { kind: "info" | "report" }
	| { kind: "coupons"; couponId?: string }
	| { kind: "item"; item: PublicMenuItem };

/** iOS は、画面を開く動きの途中では案内（モーダル）を開けない */
const OPENING_MS = Platform.OS === "ios" ? 500 : 0;

export function SelectedRestaurantDetails({
	restaurantEntry,
	openingHours = null,
	profile = null,
	store = null,
	isStorePending = false,
	failure = null,
	onRetry,
	openCouponId = null,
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

	// #1933 誤りの報告もここに含む。報告しても店舗の表示は変えない（運営が確かめてから修正する）
	const [sheet, setSheet] = useState<Sheet | null>(null);
	const closeSheet = useCallback(() => setSheet(null), []);
	const openSheet = useCallback(
		(next: Sheet) => {
			lightImpact();
			setSheet(next);
		},
		[lightImpact],
	);

	/** この画面から外へ出る操作の記録 */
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

	const address = profile?.address ?? restaurant.address ?? null;
	const handleCopyAddress = useCallback(async () => {
		if (!address) return;
		logAction("copy_address");
		await Clipboard.setStringAsync(address);
		showSnackbar(i18n.t("Restaurant.detail.access.copied"));
	}, [address, logAction, showSnackbar]);

	const phone = profile?.phone ?? null;
	const handleCall = useCallback(async () => {
		if (!phone) return;
		logAction("call");
		onStoreAction?.("phone_call");
		try {
			await Linking.openURL(buildTelUrl(phone.e164));
		} catch {
			// 電話を持たない端末（タブレットなど）では発信できない。番号だけでも控えられるようにする
			await Clipboard.setStringAsync(phone.display);
			showSnackbar(i18n.t("Restaurant.detail.contact.callUnavailable"));
		}
	}, [logAction, onStoreAction, phone, showSnackbar]);

	const handleOpenSocial = useCallback(
		async (link: GetRestaurantProfileResponse["links"][number]) => {
			logAction("social", { kind: link.kind });
			onStoreAction?.("site_open");
			try {
				await openExternalUrl(link.url);
			} catch {
				showSnackbar(i18n.t("Common.errors.unexpected"));
			}
		},
		[logAction, onStoreAction, showSnackbar],
	);

	/*
	#1629【オーナー確定】一覧を押したら «その投稿を見る»（フィード）へ行く。
	行き先は一覧と同じストアキー（`mapReviewsKey`）を使うので、取得は 1 回も増えない。
	開始位置は index で渡す（渡さないと、どれを押しても 1 件目が開く）。
	*/
	const openFeed = useCallback(
		(index: number, dishMediaId: string, dishId?: string) => {
			lightImpact();
			logFrontendEvent({
				event_name: "restaurant_detail_feed_navigate",
				error_level: "log",
				payload: { restaurant_id: restaurant.id, dish_media_id: dishMediaId, index },
			});
			router.push({
				pathname: "/[locale]/restaurant/[restaurantId]/feed",
				params: { locale, restaurantId: restaurant.id, initialIndex: String(index), dish: dishId },
			});
		},
		[lightImpact, logFrontendEvent, router, locale, restaurant.id],
	);

	const { ids: postIds, error: postsError } = useDishMediaEntriesStore(
		selectIdsByKey(mapReviewsKey(restaurant.id), "dish_media"),
		shallow,
	);
	// サムネイルは料理の投稿から取る。投稿が無い店舗だけ、店舗の画像を使う
	const thumbnailUrl =
		(postIds[0] &&
			selectEntryByMediaId(postIds[0])(useDishMediaEntriesStore.getState())?.dish_media.thumbnailImageUrl) ||
		restaurant.imageUrls?.md;

	const isClosed = profile?.isClosed === true;
	const page = isClosed ? null : store;
	const hasPage = page !== null;
	const menus = page?.menus ?? null;
	const [menuId, setMenuId] = useState<string | null>(null);
	const buildDishRows = useCallback<DishRows>(
		(posts, hasMorePosts) =>
			dishRows({
				menus,
				posts,
				hasMorePosts,
				menuId,
				onMenu: setMenuId,
				onItem: (item) => openSheet({ kind: "item", item }),
				onPosts: ({ id, cover }) => openFeed(0, cover.dish_media.id, id),
			}),
		[menus, menuId, openSheet, openFeed],
	);
	// 投稿も取得できていない場合は、同時に取得し直す。消すと、一覧の側が最初から読み込む
	const handleRetry = () => {
		lightImpact();
		if (postsError) useDishMediaEntriesStore.getState().clearByKey(mapReviewsKey(restaurant.id));
		onRetry?.();
	};

	const coupons = page?.coupons ?? [];
	const moreCoupons =
		coupons.length > 1 ? i18n.t("Restaurant.detail.moreBenefits", { n: coupons.length - 1 }) : undefined;
	const handleReserve = page?.onReserve ?? null;
	// クーポンは画面を開いた後に届く。届いてから 1 回だけ開き、閉じた後は開き直さない
	const hasCoupons = coupons.length > 0;
	const [openedMs] = useState(Date.now);
	const hasOpenedCoupon = useRef(false);
	useEffect(() => {
		if (!openCouponId || !hasCoupons || hasOpenedCoupon.current) return;
		const timer = setTimeout(
			() => {
				hasOpenedCoupon.current = true;
				// 先に別の案内を開いている場合は、置き換えない
				setSheet((now) => now ?? { kind: "coupons", couponId: openCouponId });
			},
			Math.max(0, openedMs + OPENING_MS - Date.now()),
		);
		return () => clearTimeout(timer);
	}, [openCouponId, hasCoupons, openedMs]);
	const hoursNode = <RestaurantOpeningHours hours={openingHours} isCompact={hasPage} timeZone={page?.timeZone} />;
	// クーポン券を押して来たのに取得できない場合は、クーポンのことを伝える
	const failureText = failure
		? i18n.t(`Restaurant.detail.loadFailed.${failure === "coupon" && openCouponId ? "coupon" : "info"}`)
		: null;

	const header = (
		<Card>
			<View style={styles.restaurantInfo}>
				{/* #1780 画像を持たない店舗でも空の枠にしない */}
				<RestaurantAvatar
					testID="restaurant-detail-avatar"
					uri={thumbnailUrl}
					style={styles.restaurantAvatar}
					iconSize={26}
					accessibilityLabel={restaurant.name}
				/>
				<View style={styles.restaurantDetails}>
					<BalancedText {...localeTextProps(locale, styles.restaurantName)} testID="restaurant-detail-name">
						{restaurant.name}
					</BalancedText>
					{/* #1667【オーナー確定】レビュー 0 件のときは何も出さない（«未評価» とも書かない） */}
					{meta.reviewCount > 0 || hasPage ? (
						<View style={styles.ratingRow}>
							{meta.reviewCount > 0 && (
								<View style={styles.ratingContainer}>
									{/* 星は左から塗る絵なので、右から左の言語でも向きを変えない */}
									<View {...withWritingDirection("ltr")}>
										<Stars rating={meta.averageRating} />
									</View>
									<Text testID="restaurant-detail-rating-value" style={styles.ratingText}>
										{meta.averageRating}
									</Text>
									<Text testID="restaurant-detail-review-count" style={styles.reviewCount}>
										({meta.reviewCount})
									</Text>
								</View>
							)}
							{hasPage ? (
								<View style={styles.mapSmall}>
									<SmallButton
										icon={MapPin}
										label={i18n.t("Restaurant.detail.googleMaps")}
										accessibilityLabel={i18n.t("Restaurant.detail.openInGoogleMaps")}
										onPress={handleOpenGoogleMaps}
										testID="restaurant-detail-google-maps-button"
									/>
								</View>
							) : null}
						</View>
					) : null}
					{/* ⚠️ testID は e2e（restaurantDetailRoutes / RestaurantDetailPage 等）が見ている */}
					{hasPage ? null : (
						<View style={isStorePending && styles.hidden} pointerEvents={isStorePending ? "none" : "auto"}>
							<PrimaryButton
								testID="restaurant-detail-google-maps-button"
								onPress={handleOpenGoogleMaps}
								label={i18n.t("Restaurant.detail.openInGoogleMaps")}
								icon={<MapPin size={20} color={colors.brand} />}
								labelStyle={{ color: colors.brand }}
								isLabelFitted
								contentStyle={contentWidth < 375 ? styles.mapButton : undefined}
								colors={[colors.brandTint, colors.brandTint]}
								shadowColor="transparent"
								borderRadius={8}
							/>
						</View>
					)}
				</View>
			</View>

			{failureText ? (
				<View style={styles.failure} testID="restaurant-detail-load-failure">
					<ProseText {...localeTextProps(locale, styles.failureText)} accessibilityRole="alert">
						{failureText}
					</ProseText>
					<RetryButton onPress={handleRetry} testID="restaurant-detail-load-retry" />
				</View>
			) : null}

			{isClosed ? (
				<RestaurantClosedNotice />
			) : page ? (
				<View style={styles.rows}>
					{/* #2235 クーポンは、営業時間などの行と分け、カードの先頭に券の形で置く。全文と 2 件目以降は押して開く */}
					{coupons[0] ? (
						<Pressable
							style={({ pressed }) => [styles.coupon, pressed && styles.pressed]}
							onPress={() => openSheet({ kind: "coupons" })}
							accessibilityRole="button"
							accessibilityLabel={[
								i18n.t("Booking.coupon.title"),
								couponHeadline(coupons[0], format),
								couponNote(coupons[0], format, page.today),
								moreCoupons,
							]
								.filter(Boolean)
								.join(" ")}
							accessibilityHint={i18n.t("Restaurant.detail.conditions")}
							testID="restaurant-detail-benefit">
							<CouponTicket
								headline={couponHeadline(coupons[0], format)}
								note={couponNote(coupons[0], format, page.today)}
								more={moreCoupons}
							/>
						</Pressable>
					) : null}
					{hoursNode}
					<CardRow
						icon={Store}
						label={i18n.t("Restaurant.detail.info.title")}
						onPress={() => openSheet({ kind: "info" })}
						testID="restaurant-detail-info"
					/>
					{/* 「予約する」の代わり。電話番号の無い店舗では、理由だけを示す。再開の時期は予約の画面にある */}
					{page.closedReason && phone ? (
						<CardRow
							icon={Phone}
							label={i18n.t("Booking.callToBook")}
							note={phone.display}
							onPress={handleCall}
							testID="restaurant-detail-call"
						/>
					) : null}
					{page.closedReason ? (
						<Text {...localeTextProps(locale, styles.closedReason)} testID="restaurant-detail-booking-closed">
							{i18n.t(`Booking.${page.closedReason}Title`)}
						</Text>
					) : null}
				</View>
			) : (
				hoursNode
			)}

			{/* #1933 押せることが分かるように、アイコン・下線・44 の高さで示す。
			    #2235 店舗情報の行がある店舗では、その中に置く（料理の投稿を最初の画面に収める） */}
			{page ? null : (
				<TouchableOpacity
					style={styles.reportEntry}
					onPress={() => openSheet({ kind: "report" })}
					accessibilityRole="button"
					accessibilityLabel={i18n.t("Restaurant.report.accessibility.open", { name: restaurant.name })}
					testID="restaurant-detail-report-button">
					<MessageSquareWarning size={14} color={colors.textSecondary} />
					<Text style={styles.reportEntryLabel}>{i18n.t("Restaurant.report.action")}</Text>
				</TouchableOpacity>
			)}
		</Card>
	);

	return (
		// アプリ全体はまだ右から左の並びに対応していない（`lib/rtlLocales.ts`）。この画面の中だけ向きを合わせる
		<View {...withWritingDirection(isRtlLocale(locale) ? "rtl" : "ltr", styles.container)}>
			<RestaurantReviewsTab
				restaurantId={restaurant.id}
				onItemPress={openFeed}
				listHeader={header}
				tabBar={<PostsHeading />}
				dishRows={hasPage ? buildDishRows : null}
				isPending={page ? !page.isSettled : isStorePending}
				filterKey={menuId}
				onRefresh={onRetry}
			/>
			{handleReserve ? (
				<View style={[styles.bar, { paddingBottom: Math.max(insets.bottom, 12) }]} testID="restaurant-detail-footer">
					<SubmitButton
						label={i18n.t("Booking.bookTitle")}
						icon={CalendarCheck}
						onPress={() => handleReserve()}
						testID="restaurant-detail-reserve-button"
					/>
				</View>
			) : null}
			{/* 閉じたら外す（残すと、前回の選択が次に開いたときに表示され、誤送信になる） */}
			{sheet?.kind === "report" ? (
				<ReportRestaurantSheet
					visible
					restaurantId={restaurant.id}
					restaurantName={restaurant.name}
					onClose={closeSheet}
				/>
			) : null}
			{sheet?.kind === "coupons" ? (
				<CouponSheet
					coupons={coupons}
					initialId={sheet.couponId}
					onBook={
						handleReserve
							? (couponId) => {
									closeSheet();
									handleReserve(couponId);
								}
							: undefined
					}
					onClose={closeSheet}
				/>
			) : null}
			{sheet?.kind === "info" && store ? (
				<StoreInfoSheet
					restaurantId={restaurant.id}
					restaurantName={restaurant.name}
					address={address}
					profile={profile}
					news={store.news}
					photos={store.photos}
					onCopyAddress={handleCopyAddress}
					onCall={handleCall}
					onOpenLink={handleOpenSocial}
					onOpenPhoto={(index) => {
						closeSheet();
						store.onOpenPhoto(index);
					}}
					onClose={closeSheet}
				/>
			) : null}
			{sheet?.kind === "item" ? <MenuItemSheet item={sheet.item} onClose={closeSheet} /> : null}
		</View>
	);
}

/** カードの中の 1 行。営業時間の見出し行と同じ形（アイコン・太字・右端に開く操作） */
function CardRow({
	icon: Icon,
	label,
	note,
	onPress,
	testID,
}: {
	icon: LucideIcon;
	label: string;
	/** 右端に添える補足 */
	note?: string;
	onPress: () => void;
	testID: string;
}) {
	const styles = useThemedStyles(createStyles);
	const { colors } = useAppTheme();
	return (
		<Pressable
			style={({ pressed }) => [styles.cardRow, pressed && styles.pressed]}
			onPress={onPress}
			accessibilityRole="button"
			accessibilityLabel={[label, note].filter(Boolean).join(" ")}
			testID={testID}>
			<Icon size={16} color={colors.textSecondary} />
			<Text {...localeTextProps(i18n.locale, styles.cardRowLabel)} numberOfLines={1}>
				{label}
			</Text>
			{note ? <Text style={styles.cardRowNote}>{note}</Text> : null}
			<ForwardIcon size={16} color={colors.textSecondary} />
		</Pressable>
	);
}

/** 登録の無い店舗の一覧の見出し */
function PostsHeading() {
	const styles = useThemedStyles(createStyles);
	return (
		<View style={styles.tabContainer}>
			<View style={styles.tab} testID="restaurant-detail-tab-posts">
				<Text style={styles.tabText} accessibilityRole="header">
					{i18n.t("Restaurant.everybodyPostsTitle")}
				</Text>
			</View>
		</View>
	);
}

const createStyles = (c: Palette) =>
	StyleSheet.create({
		container: { flex: 1, backgroundColor: c.surface },
		restaurantInfo: {
			flexDirection: "row",
			alignItems: "center",
			marginVertical: 4,
		},
		restaurantAvatar: {
			width: 60,
			height: 60,
			borderRadius: 20,
		},
		restaurantDetails: {
			flex: 1,
			marginStart: 12,
		},
		restaurantName: {
			fontSize: 18,
			fontWeight: "bold",
			color: c.textStrong,
			marginBottom: 4,
		},
		ratingContainer: {
			flexDirection: "row",
			alignItems: "center",
			// 右から左の言語でも、星と数値の間が同じ幅になるように gap で空ける（星は常に左から右に置くため）
			gap: 6,
		},
		ratingText: {
			fontSize: 14,
			fontWeight: "600",
			color: c.textStrong,
		},
		reviewCount: {
			fontSize: 12,
			color: c.textMuted,
		},
		// 評価と「Google マップ」。幅に収まらない言語では、ボタンを次の行へ送る
		ratingRow: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 4, marginBottom: 4 },
		mapSmall: { marginStart: "auto" },
		hidden: { opacity: 0 },
		failure: {
			flexDirection: "row",
			alignItems: "center",
			gap: 12,
			marginTop: 12,
			paddingVertical: 8,
			paddingHorizontal: 12,
			borderRadius: 8,
			backgroundColor: c.surfaceSubtle,
		},
		failureText: { flex: 1, fontSize: 13, lineHeight: 19, color: c.textPrimaryAlt },
		coupon: { marginTop: 8, marginBottom: 4 },
		// 幅 360 の端末だけ、「Google マップで開く」を 1 行に収めるために詰める
		mapButton: { gap: 8, paddingHorizontal: 12 },
		// カードの内側の余白と、行の高さ 40 が持つ余白が重なるため、上下を詰める
		rows: { marginTop: 4, marginBottom: -10 },
		cardRow: { flexDirection: "row", alignItems: "center", gap: 6, minHeight: 40 },
		pressed: { opacity: 0.6 },
		// 行の名前（アイコン 16 と間隔 6 の右）にそろえる。下は、行の高さ 40 が持つ余白と同じだけ空ける
		closedReason: { paddingStart: 22, paddingBottom: 10, fontSize: 12, lineHeight: 17, color: c.textSecondary },
		cardRowLabel: { flex: 1, fontSize: 14, lineHeight: 20, fontWeight: "500", color: c.textSecondaryStrong },
		cardRowNote: { fontSize: 13, color: c.textSecondary },
		// #1933 誤りの報告。minHeight 44 はタップ領域の下限（#1671 で «押せない» を実機で確認している）
		reportEntry: {
			flexDirection: "row",
			alignItems: "center",
			justifyContent: "center",
			gap: 6,
			minHeight: 44,
		},
		reportEntryLabel: {
			fontSize: 13,
			color: c.textSecondary,
			textDecorationLine: "underline",
		},
		tabContainer: {
			flexDirection: "row",
			paddingHorizontal: 16,
			backgroundColor: c.surface,
		},
		tab: {
			flex: 1,
			paddingVertical: 12,
			alignItems: "center",
			borderBottomWidth: 2,
			borderBottomColor: c.brand,
		},
		tabText: {
			fontSize: 16,
			color: c.brand,
			fontWeight: "600",
		},
		bar: { paddingHorizontal: 16, paddingTop: 12, backgroundColor: c.surface },
	});
