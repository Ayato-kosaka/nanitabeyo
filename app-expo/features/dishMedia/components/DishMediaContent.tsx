import React, { useState, useMemo, useEffect, useCallback, useRef } from "react";
import { Pressable, View, Text, StyleSheet, type LayoutChangeEvent } from "react-native";
import { LinearGradient } from "expo-linear-gradient";
import { ChevronRight, Gift } from "lucide-react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Image } from "expo-image";
import VideoPlayer from "../../../components/VideoPlayer";
import { ExternalEmbedPlayer } from "./ExternalEmbedPlayer";
import { ActionButtons } from "./ActionButtons";
import { DishReviewsSection } from "./DishReviewsSection";
import type { StoreBenefits } from "../hooks/useCouponRestaurants";
import { useMediaTracking } from "../hooks/useMediaTracking";
import { useOpenRestaurant } from "../hooks/useOpenRestaurant";
import i18n from "@/lib/i18n";
// #1629 / #1779 `dishes.name` は廃止。カテゴリの表記を locale で引く。
import { resolveDishCategoryLabel } from "@/features/myDishes/dishCategoryLabel";
import { DishPriceBand } from "@/components/DishPriceBand";
import { PrButton } from "@/components/PrBadge";
import { LoadingIndicator } from "@/components/LoadingIndicator";
import {
	NormalizedDishMediaEntry,
	selectEntryByMediaId,
	selectEntryByReviewId,
	useDishMediaEntriesStore,
	IdType,
} from "@/stores/useDishMediaEntriesStore";
import type {
	MediaProcessingStatus,
	QueryDishMediaByIdsResponse,
	ReportExternalEmbedPlaybackResponse,
} from "@shared/api/v1/res";
import { useAPICall } from "@/hooks/useAPICall";
import { useLogger } from "@/hooks/useLogger";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, { runOnJS, useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";
import { SkeletonShimmer } from "@/components/SkeletonShimmer";
import { type DishMediaBackgroundImageState } from "@/features/dishMedia/hooks/useDishMediaBackgroundImageResources";
import { getDishMediaBackgroundImageUri } from "@/features/dishMedia/utils/backgroundImage";
// #1509 全画面メディアの上の文字・黒背景は「常に同じ見え方」が仕様のため、テーマ非追従の FixedColors を使う
import { FixedColors } from "@/constants/Palette";
import { mediaIconShadow, mediaTextShadow } from "@/constants/mediaStyles";
import { BalancedText } from "@/components/BalancedText";
import { withWritingDirection } from "@/features/restaurant/lib/writingDirection";
import { isRtlLocale } from "@/lib/rtlLocales";

interface DishMediaContentProps {
	id: string;
	carouselRef?: React.RefObject<any>;
	isActive: boolean;
	getTitle?: (item: NormalizedDishMediaEntry) => string | null;
	sessionId: string;
	entriesKey: string;
	idType: IdType;
	onCardPress?: (entry: NormalizedDishMediaEntry) => void;
	displayIndex?: number;
	backgroundImageState: DishMediaBackgroundImageState;
	/** #1375 「食べたを記録」を出すか（検索動線の DishMediaMap では false）。既定 true */
	showRecordEaten?: boolean;
	/**
	 * #1375（5 巡目・性能レビュー B-2）**動画プレイヤーを実体化してよいセルか。**
	 *
	 * `DishMediaFeed` の `windowSize={5}` は前後 2 ページぶんのセルを «見えていないのに»
	 * マウントする。動画セルはそのぶん `expo-video` の `useVideoPlayer`
	 * （native は AVPlayer / ExoPlayer の実体）を作るので、**同時に最大 5 本の
	 * デコーダが立つ**。低メモリ端末で落ちる・フィードが重いの直接の原因になりうる。
	 *
	 * 隣（±1）だけは先読みしたい（スワイプした瞬間に黒画面を出さないため）ので、
	 * «見えている ±1» を親が判定してここへ渡す。範囲外のセルは背景画像だけを描く。
	 * 既定 true = 単体で使う `DishMediaMap` のカルーセルは今までどおり。
	 */
	isNearActive?: boolean;
	/** #2234 店舗の ID → 特典の内容（「ビール1杯無料」「（￥3,000以上）」など） */
	storeBenefits?: StoreBenefits;
	/**
	 * #2234 上部を押すと店舗詳細を開くか。店舗名を見出しに出す画面だけで指定する。
	 * 特典の行を押した場合は、そのクーポンの内容を開いた状態にする
	 */
	opensRestaurantFromHeader?: boolean;
}

export default function DishMediaContent({
	id,
	carouselRef,
	isActive,
	getTitle = (item) => item.restaurant.name,
	sessionId,
	entriesKey,
	idType,
	onCardPress, // #613 【設計】カード押下時のコールバック
	displayIndex,
	backgroundImageState,
	showRecordEaten,
	isNearActive = true,
	storeBenefits,
	opensRestaurantFromHeader = false,
}: DishMediaContentProps) {
	// #940 【修正】entry 未取得時に throw する前に理由を記録する。throw 自体は残す
	// (このコンポーネントは entry の存在を前提に構築されており、無ければ描画できないため)。
	// ErrorBoundary(親の DishMediaMap.renderCarouselItem に設置済み)がこの throw を捕捉し、
	// カード単位のリトライ表示に変換することで white screen を防ぐ
	const { logFrontendEvent } = useLogger();

	// #530 【設計】dishMediaEntry を useState で管理し、ポーリング結果を反映できるようにする
	const [dishMediaEntry, setDishMediaEntry] = useState<NormalizedDishMediaEntry>(() => {
		const state = useDishMediaEntriesStore.getState(); // ← subscribe しない snapshot 読み
		const entry = idType === "dish_media" ? selectEntryByMediaId(id)(state) : selectEntryByReviewId(id)(state);
		if (!entry) {
			logFrontendEvent({
				event_name: "dish_media_content_entry_missing",
				error_level: "error",
				payload: { id, idType, entriesKey },
			});
			throw new Error("DishMediaContent: entry is undefined");
		}
		return entry;
	});

	const { callBackend } = useAPICall();
	const insets = useSafeAreaInsets();

	/*
	#1641 **埋め込みが再生できなかったことをサーバへ知らせる。**

	定期的な死活監視は無い（このリポジトリに cron は 1 本も無い）。取り込んだ後で
	楽曲の権利ブロックが入る / 投稿者が埋め込みを切る、は実際に起きるが、
	**実際に踏んだ端末が知らせない限り誰も気づけない**。

	⚠️ **送るのは «確かめ直して» という合図だけで、判定は送らない。** 端末が再生できない
	   理由は投稿の側とは限らない（機内モード・WebView が殺された直後）。サーバが
	   provider へ問い合わせ直して判定する（`reportUnplayable`）。
	⚠️ **失敗を握り潰す。** これは画面の裏で自動的に飛ぶ呼び出しで、ユーザーには
	   «再生できなかった» という結果が既に見えている。ここで失敗を見せる意味が無い。
	*/
	const handleEmbedUnplayable = useCallback(() => {
		const dishMediaId = dishMediaEntry.dish_media.id;
		callBackend<Record<string, never>, ReportExternalEmbedPlaybackResponse>(
			`v1/dish-media/imports/${dishMediaId}/playback-report`,
			// 本文は空。**端末に «理由» を送らせない**（送らせると保存したくなる）
			{ method: "POST", requestPayload: {} },
		).catch((error) => {
			logFrontendEvent({
				event_name: "external_embed_playback_report_failed",
				error_level: "warn",
				payload: { dishMediaId, error: error instanceof Error ? error.message : String(error) },
			});
		});
	}, [callBackend, dishMediaEntry.dish_media.id, logFrontendEvent]);
	const [rightActionsWidth, setRightActionsWidth] = useState(0);

	const { handleVideoProgress, handleVideoLoop } = useMediaTracking({
		isActive,
		sessionId,
		source: entriesKey,
		dishMedia: dishMediaEntry.dish_media,
	});

	// #530 【設計】処理ステータスをメディア共通で扱う（動画/画像共通）
	const mediaProcessingStatus = dishMediaEntry.dish_media.media_processing_status as MediaProcessingStatus;
	const isProcessing = mediaProcessingStatus === "processing";
	const isFailed = mediaProcessingStatus === "failed";
	const isVideo = dishMediaEntry.dish_media.media_type === "video";
	const hasMediaUrl = Boolean(dishMediaEntry.dish_media.mediaUrl);

	// #630 【設計】背景画像として使用する URI を統一（動画/画像で分岐）
	const bgUri = useMemo(() => getDishMediaBackgroundImageUri(dishMediaEntry), [dishMediaEntry]);
	// #937 【仕様】alt / accessibilityLabel は «料理名 → 無ければ店舗名»。
	// #1629 で «料理名» の出所は `dish_categories.labels`（locale 引き）に確定し、
	// #1779 で `dishes.name` は列ごと削除した。落ちたときの店舗名フォールバックは元のまま。
	const dishCategoryLabelForA11y = useMemo(
		() => resolveDishCategoryLabel(dishMediaEntry.dish.categoryLabels, i18n.locale),
		[dishMediaEntry.dish.categoryLabels],
	);

	// #630 【設計】防御的プログラミング: bgUri が undefined の場合に警告
	useEffect(() => {
		if (!bgUri) {
			console.warn("[DishMediaContent] bgUri is undefined", {
				mediaId: dishMediaEntry.dish_media.id,
				mediaType: dishMediaEntry.dish_media.media_type,
				hasMediaUrl: Boolean(dishMediaEntry.dish_media.mediaUrl),
				hasThumbnail: Boolean(dishMediaEntry.dish_media.thumbnailImageUrl),
			});
		}
	}, [bgUri]); // #630 bgUri 変更時のみチェック（他の値はログ用コンテキストのみ）

	const benefit = storeBenefits?.get(dishMediaEntry.restaurant.id);
	const openRestaurant = useOpenRestaurant(dishMediaEntry.restaurant, dishMediaEntry.dish_media.id);

	// 【設計】メディア処理状況のポーリング
	useEffect(() => {
		const mediaId = dishMediaEntry.dish_media.id;
		const shouldPoll =
			isActive &&
			dishMediaEntry.dish_media.media_processing_status === "processing" &&
			!dishMediaEntry.dish_media.mediaUrl;

		if (!shouldPoll) return;

		let cancelled = false;
		const INTERVAL = 3000; // 3秒

		let timeoutId: ReturnType<typeof setTimeout> | null = null;

		const poll = async () => {
			if (cancelled) return;

			try {
				const res = await callBackend<{ ids: string[] }, QueryDishMediaByIdsResponse>("v1/dish-media", {
					method: "GET",
					requestPayload: { ids: [mediaId] },
				});

				const updated = res.items[0];
				if (!updated) {
					// アイテムが見つからない場合はポーリング終了
					return;
				}

				// Zustand store 更新
				useDishMediaEntriesStore.getState().upsertDishMediaEntries([updated]);

				if (cancelled) return;

				// ローカル state 更新（構造に応じてマージ）
				setDishMediaEntry((prev) => ({
					...prev,
					dish_media: {
						...prev.dish_media,
						...updated.dish_media,
					},
				}));

				const status = updated.dish_media.media_processing_status;
				const hasUrl = Boolean(updated.dish_media.mediaUrl);
				if ((status === "completed" && hasUrl) || status === "failed") return;
			} catch (e) {
				console.error(e);
				// エラー時はポーリング終了（無限ポーリング防止）
				return;
			}

			if (!cancelled) timeoutId = setTimeout(poll, INTERVAL);
		};

		poll();

		return () => {
			cancelled = true;
			if (timeoutId !== null) clearTimeout(timeoutId);
		};
	}, [
		isActive,
		callBackend,
		dishMediaEntry.dish_media.id,
		dishMediaEntry.dish_media.media_processing_status,
		dishMediaEntry.dish_media.mediaUrl,
	]);

	const [headerHeight, setHeaderHeight] = useState(HEADER_HEIGHT);
	const headerBottom = HEADER_TOP + headerHeight;
	// 位置（layout.y）は使わない。ブラウザ版では、間に挟まる要素のために画面の上端からの値が返る
	const measureHeader = useCallback(
		({ nativeEvent: { layout } }: LayoutChangeEvent) => setHeaderHeight(layout.height),
		[],
	);

	// #802 【設計】画像リソース取得に失敗した場合は skeleton を出し続けない。
	// 既存実装でも画像ロード error 専用 UI はなく、loading 中のみ skeleton を表示していた。
	// 新実装では ready の ImageRef がある場合だけ背景 Image を mount し、error 時は黒背景/背面背景にフォールバックする。
	const shouldShowSkeleton =
		(backgroundImageState.status === "idle" || backgroundImageState.status === "loading") && !isFailed && !isProcessing;

	// #613 TapGesture 用の pressed state
	const pressed = useSharedValue(0);
	const pressStyle = useAnimatedStyle(() => ({
		opacity: withTiming(pressed.value ? 0.95 : 1, { duration: 80 }),
	}));

	const buttonsGesture = useMemo(
		() =>
			Gesture.Tap()
				.maxDistance(9999) // 指が多少動いても成立
				.onBegin(() => {
					// 何もしなくてOK。成立させるのが目的。
				}),
		[],
	);
	// #1375 埋め込みの再生ボタン用。buttonsGesture と同じ目的だが、1 つの gesture は
	// 1 つの GestureDetector にしか付けられないため別インスタンスにする
	const embedButtonGesture = useMemo(
		() =>
			Gesture.Tap()
				.maxDistance(9999)
				.onBegin(() => {}),
		[],
	);
	const tapGesture = useMemo(() => {
		return (
			Gesture.Tap()
				// #611 横スワイプと競合しないように maxDistance を設定
				.maxDistance(10)
				// #694 【設計】ボタン操作中は親Tapを失敗させる（縁タップ誤発火防止）
				.requireExternalGestureToFail(buttonsGesture, embedButtonGesture)
				.onBegin(() => {
					if (onCardPress) pressed.value = 1;
				})
				.onFinalize(() => {
					pressed.value = 0;
				})
				.onEnd(() => {
					if (!onCardPress) return;
					// dishMediaEntry をJS側に渡して ActionSheet を開く
					runOnJS(onCardPress)(dishMediaEntry);
				})
		);
	}, [onCardPress, dishMediaEntry, pressed, buttonsGesture, embedButtonGesture]);

	// #2234 店舗名のまとまりを押す操作。横方向の切り替えと競合しないよう、カードを押す操作と同じ距離で打ち切る。
	// PR の表示（説明の開閉）と特典の行（クーポンを開く）は、同じ場所で別の操作を持つため優先する
	const prGesture = useMemo(
		() =>
			Gesture.Tap()
				.maxDistance(9999)
				.onBegin(() => {}),
		[],
	);
	const benefitGesture = useMemo(
		() =>
			Gesture.Tap()
				.maxDistance(9999)
				.onBegin(() => {}),
		[],
	);
	const headerGesture = useMemo(
		() =>
			Gesture.Tap()
				.enabled(opensRestaurantFromHeader)
				.maxDistance(10)
				.requireExternalGestureToFail(prGesture, benefitGesture)
				.onEnd(() => {
					runOnJS(openRestaurant)();
				}),
		[opensRestaurantFromHeader, openRestaurant, prGesture, benefitGesture],
	);

	return (
		/*
		#1742 testID はカード押下（= ActionSheet を開く導線）を e2e から叩くための口。
		ここを押したときのシートが Android でナビゲーションバーへ潜っていた。

		⚠️ **active なカードだけ別の testID にする。** カルーセルは前後のセルも一緒に描くので、
		同じ testID で `atIndex(0)` を掴むと «画面内に 75% 見えていない» 隣のセルへ当たり、
		Detox が「その View は押せない」で失敗する（実測: run 33415277422）。
		active は常に 1 枚（`DishMediaMap.loop.test.tsx` が固定している）ので、
		これで «いま真ん中に見えているカード» を一意に指せる。
		*/
		<View style={styles.container} testID={isActive ? "dish-media-card-active" : "dish-media-card"}>
			<GestureDetector gesture={tapGesture}>
				<Animated.View style={[StyleSheet.absoluteFill, pressStyle]}>
					{/* #802 【設計】表示側 Image の load/display イベントには依存しない。 */}
					{backgroundImageState.status === "ready" && (
						<Image
							source={backgroundImageState.image}
							cachePolicy="memory-disk"
							transition={100}
							style={StyleSheet.absoluteFill}
							contentFit="cover"
							recyclingKey={`${dishMediaEntry.dish_media.id}::${bgUri ?? ""}`}
							// #937 【仕様】料理名(無ければ店舗名)を伝える情報画像として alt/accessibilityLabel を付与する
							alt={dishCategoryLabelForA11y ?? dishMediaEntry.restaurant.name}
							accessibilityLabel={dishCategoryLabelForA11y ?? dishMediaEntry.restaurant.name}
						/>
					)}
					{/* #630 【設計】動画の場合のみ VideoPlayer を重ねて表示。
					    #1375（5 巡目・性能 B-2）ただし «見えている ±1» のセルだけ。範囲外は背景画像のまま
					    （プレイヤーを作らない = デコーダを立てない）。isNearActive の doc を参照 */}
					{isNearActive &&
						isVideo &&
						hasMediaUrl &&
						!isProcessing &&
						!isFailed &&
						dishMediaEntry.dish_media.mediaUrl && (
							<VideoPlayer
								uri={dishMediaEntry.dish_media.mediaUrl}
								style={StyleSheet.absoluteFill}
								shouldPlay={isActive}
								poster={backgroundImageState.status === "ready" ? backgroundImageState.image : undefined}
								onProgress={handleVideoProgress}
								onLoop={handleVideoLoop}
							/>
						)}
					{/* #1375 4 巡目実機確認: SNS 取り込み（render_type='external_embed'）の再生。
					    mediaUrl は自ストレージに実体が無いので常に null。ここが無いと
					    取り込んだリールは «サムネイルが出るだけで再生できない»（実機で指摘された）。
					    web は iframe、ネイティブは WebView（ビルドに在れば）/ アプリ内ブラウザで再生する */}
					{dishMediaEntry.dish_media.externalEmbed && !isProcessing && !isFailed && (
						<ExternalEmbedPlayer
							embed={dishMediaEntry.dish_media.externalEmbed}
							isActive={isActive}
							onUnplayable={handleEmbedUnplayable}
							blockParentTapGesture={embedButtonGesture}
						/>
					)}
				</Animated.View>
			</GestureDetector>

			{/* #2234 【設計】白い皿・木目のような明るい写真でも、上部と下部の文字を読めるようにする。
			    文字を箱に入れると写真より目立つため、写真の側を暗くする。主役は写真なので、暗くするのは文字のある
			    範囲だけにとどめ、カードの高さの 3 割以上は写真のまま残す。
			    上側の高さは、見出しの下端（店舗名が 2 行の店舗・特典の無い店舗で変わる）に合わせる。
			    右の操作列のために下側を高くしない。操作の文字は、影と太さで読めるようにする（ActionButtons） */}
			<LinearGradient
				pointerEvents="none"
				colors={["rgba(0,0,0,0.3)", "rgba(0,0,0,0.28)", "rgba(0,0,0,0)"]}
				locations={[0, 0.6, 1]}
				style={[styles.topShade, { height: headerBottom + TOP_SHADE_FADE }]}
			/>
			<LinearGradient
				pointerEvents="none"
				colors={["rgba(0,0,0,0)", "rgba(0,0,0,0.44)", "rgba(0,0,0,0.66)"]}
				locations={[0, 0.3, 1]}
				style={styles.bottomShade}
			/>

			{/* #630 【UX】背景画像ロード中のスケルトン表示（processing/error より下層） */}
			{shouldShowSkeleton && (
				<View style={styles.skeletonOverlay} pointerEvents="none">
					<SkeletonShimmer width="100%" height="100%" />
				</View>
			)}

			{/* #530 【設計】処理中オーバーレイ（メディア共通） */}
			{isProcessing && (
				<View style={styles.processingOverlay} pointerEvents="none" testID="dish-media-processing-overlay">
					<LoadingIndicator size="large" />
					<Text style={styles.processingText}>{i18n.t("DishMediaContent.processing")}</Text>
				</View>
			)}

			{/*
			#1629【41】【設計】**«お知らせ» は操作を奪わない。**

			オーナー実機報告:

			> グリッド画面の「このメディアは現在ご利用いただけません。」が出てると、投稿削除出来ない

			この帯は `StyleSheet.absoluteFillObject` + `zIndex: 5` で画面全面を覆う。
			`pointerEvents` を指定しない View は既定 `"auto"` なので **タップを自分で受け取る**。
			一方「…」メニュー（`ActionButtons` → `DishMediaMoreMenu`）を含む下部の操作列は
			zIndex を持たないので、この帯の**下**に潜り、押しても帯に吸われていた。
			利用できないメディアほど «消したい» のに、そのときだけ消せない状態だった。

			直し方は «zIndex を下げる» ではない。帯は状態を伝えるためのもので、
			**その位置に出ていること自体に意味がある**（メディアの上に重ねる）。
			正しいのは 2 つ:

			1. 帯は `pointerEvents="none"`。中に押せるものが 1 つも無いので、
			   タップは下の操作へ素通りさせる（処理中の帯も同じ理由で同じ扱い）
			2. 操作（ヘッダーとアクション列）は帯より **上**へ置く。
			   素通りするだけだと «押せるが 60% の黒に隠れて見えない» ままになる

			⚠️ 帯の中に押せるもの（再試行など）を足すときは、`pointerEvents="none"` を
			   外すのではなく `"box-none"` にして、押せる要素にだけ当たるようにすること
			*/}
			{isFailed && (
				<View style={styles.errorOverlay} pointerEvents="none" testID="dish-media-error-overlay">
					<Text style={styles.errorText}>{i18n.t("DishMediaContent.errors.mediaUnavailable")}</Text>
				</View>
			)}

			{/* Top Header */}
			<GestureDetector gesture={headerGesture}>
				<View
					style={styles.topHeader}
					onLayout={measureHeader}
					testID={isActive ? "dish-media-header-active" : "dish-media-header"}>
					<BalancedText style={styles.menuName}>{getTitle(dishMediaEntry)}</BalancedText>
					{/* #956 【仕様】評価表示は「投稿者が付けた星」(DishReviewsSection側)のみとし、
					    平均評価はレビュー数が少ないフェーズでは目安として機能しないため表示しない */}
					{/* #1774 価格帯はここに出す。API は前から返していたが、**読む画面が無かった**。
					    根拠（価格つきレビュー3件以上・通貨が定まる）が無ければ何も描かない。
					    ⚠️ «3件未満なら» のような条件をここへ書かないこと。判定は
					    shared/utils/priceBand.ts が唯一の置き場で、ここは値の有無だけを見る */}
					{/* #2197 店舗から報酬や無料の提供を受けた投稿の「PR」。再生中は常に表示する（法令上の表示）。
					    #2234 店舗名の位置が投稿ごとに変わらないよう、価格帯の行の先頭に置く */}
					<GestureDetector gesture={prGesture}>
						<View style={styles.priceRow}>
							<PrButton sponsorship={dishMediaEntry.dish_media.sponsorship}>
								<DishPriceBand
									priceBand={dishMediaEntry.dish.priceBand}
									style={styles.priceBandText}
									testID="dish-media-price-band"
								/>
							</PrButton>
						</View>
					</GestureDetector>
					{/* #2234 【設計】特典は、店舗名・価格帯と同じ «影つきの白い文字» で内容だけを書く。
					    料理の写真が主役のため、箱や地色で目立たせず、1 行に収める。長い名称は省略し、必要な会計額は残す。
					    名称・期間などの全文は、押して開くクーポンの一覧で読める */}
					{benefit !== undefined && (
						<View style={styles.benefitRow} pointerEvents="box-none" testID="dish-media-benefit-row">
							<GestureDetector gesture={benefitGesture}>
								<Pressable
									style={({ pressed }) => [styles.benefit, pressed && styles.benefitPressed]}
									onPress={() => openRestaurant(benefit.couponId)}
									disabled={!opensRestaurantFromHeader}
									accessibilityRole="link"
									accessibilityLabel={[benefit.benefit, benefit.condition].filter(Boolean).join(" ")}
									accessibilityHint={i18n.t("Restaurant.detail.conditions")}
									testID={isActive ? "dish-media-benefit-active" : "dish-media-benefit"}>
									<View style={styles.benefitIcon}>
										<Gift size={14} color={FixedColors.onMedia} strokeWidth={2.25} />
									</View>
									<View
										{...withWritingDirection(isRtlLocale(i18n.locale) ? "rtl" : "ltr", [
											styles.benefitLine,
											// 全角の括弧は、それ自体に余白がある
											benefit.condition?.startsWith("（") !== true && styles.benefitSpace,
										])}>
										<Text style={[styles.benefitText, styles.benefitName]} numberOfLines={1}>
											{benefit.benefit}
										</Text>
										{benefit.condition ? <Text style={styles.benefitText}>{benefit.condition}</Text> : null}
									</View>
									{opensRestaurantFromHeader && (
										<View style={styles.benefitIcon}>
											<ChevronRight size={14} color={FixedColors.onMedia} strokeWidth={2.5} />
										</View>
									)}
								</Pressable>
							</GestureDetector>
						</View>
					)}
				</View>
			</GestureDetector>

			<DishReviewsSection
				id={id}
				idType={idType}
				// 右の操作列（右端から 16）の左に 12 を空ける。口コミのハートが、操作列の文字と重ならないようにする
				paddingRight={rightActionsWidth + insets.right + 16 + 12}
				carouselRef={carouselRef}
				isStorePhoto={dishMediaEntry.dish_media.isStorePhoto}
			/>

			{/* Action Buttons */}
			{/* #1629【41】testID は «帯より上に居る» ことを回帰テストが確かめるための口 */}
			<View pointerEvents="box-none" style={styles.bottomSection} testID="dish-media-bottom-section">
				<View pointerEvents="box-none" style={styles.actionRow}>
					<ActionButtons
						id={id}
						idType={idType}
						showRecordEaten={showRecordEaten}
						onLayout={(width) => setRightActionsWidth(width)}
						buttonsGesture={buttonsGesture}
						/* #1579 前面のカードのボタンだけ e2e から一意に掴めるようにする */
						isActive={isActive}
					/>
				</View>
			</View>
		</View>
	);
}

/**
 * #1629【41】操作（ヘッダー・アクション列）の重ね順。
 * «処理中» / «利用いただけません» のお知らせの帯（`zIndex: 5`）より必ず大きいこと。
 */
const OVERLAY_CONTROLS_Z_INDEX = 6;
const HEADER_TOP = 60;
/** 見出しの高さ。測り終えるまでは、店舗名 1 行・価格帯・特典のある店舗の値を使う */
const HEADER_HEIGHT = 78;
/** 上側の濃淡を、見出しの下端から延ばす長さ */
const TOP_SHADE_FADE = 47;

const styles = StyleSheet.create({
	container: {
		flex: 1,
		backgroundColor: FixedColors.mediaBackground,
	},
	topHeader: {
		position: "absolute",
		top: HEADER_TOP,
		left: 16,
		right: 16,
		// #1629【41】ここは元から帯（zIndex 5）より上だった。下部の操作列だけが潜っていた
		zIndex: 10,
	},
	topShade: { position: "absolute", top: 0, left: 0, right: 0 },
	// 低い端末では、カードの高さの 45% までに抑える。これより低くすると、口コミ 2 件の投稿日が明るい写真で読めない
	bottomShade: { position: "absolute", bottom: 0, left: 0, right: 0, height: 260, maxHeight: "45%" },
	menuName: {
		fontSize: 28,
		fontWeight: "700",
		color: FixedColors.onMedia,
		...mediaTextShadow,
		marginBottom: 4,
		letterSpacing: -0.5,
		lineHeight: 34,
	},
	priceRow: { alignSelf: "flex-start" },
	/*
	押せる範囲は文字より広くとる。カードは 0.85 倍に縮小して表示されるため（DishMediaMap の PARALLAX_SCALE）、
	高さ 52 が画面上の 44 になる。広げた分は負の余白で戻し、文字の位置と見出しの高さは変えない。
	上は価格帯の行（PR の操作がある）に重ねず、下へ広げる。
	*/
	benefitRow: { flexDirection: "row", marginBottom: -30, marginHorizontal: -10 },
	benefit: {
		flexDirection: "row",
		alignItems: "center",
		// 長い名称を見出しの幅で省略し、「>」を残す
		flexShrink: 1,
		gap: 4,
		paddingTop: 4,
		paddingBottom: 30,
		paddingHorizontal: 10,
	},
	benefitPressed: { opacity: 0.7 },
	benefitLine: { flexDirection: "row", flexShrink: 1 },
	benefitSpace: { gap: 4 },
	benefitIcon: {
		height: 18,
		justifyContent: "center",
		...mediaIconShadow,
	},
	// 価格帯（`DishPriceBand`）と同じ大きさ・太さ
	benefitName: { flexShrink: 1 },
	benefitText: {
		fontSize: 13,
		lineHeight: 18,
		fontWeight: "600",
		color: FixedColors.onMedia,
		...mediaTextShadow,
	},
	// #1774 動画・写真の上に重なるので、menuName と同じ «白 + 影» で読めるようにする
	priceBandText: {
		color: FixedColors.onMedia,
		lineHeight: 18,
		...mediaTextShadow,
	},
	bottomSection: {
		// #1629【41】「…」メニューを含む操作列。お知らせの帯（zIndex 5）より上に置く
		zIndex: OVERLAY_CONTROLS_Z_INDEX,
		position: "absolute",
		bottom: 0,
		left: 0,
		right: 0,
		paddingHorizontal: 16,
		paddingTop: 16,
		paddingBottom: 32,
	},
	actionRow: {
		flexDirection: "row",
		alignItems: "flex-end",
		justifyContent: "flex-end",
	},
	// #630 【UX】背景画像ロード中のスケルトン表示（processing/error より下層 zIndex=2）
	skeletonOverlay: {
		...StyleSheet.absoluteFillObject,
		zIndex: 2,
	},
	// #511 【設計】処理中オーバーレイスタイル
	processingOverlay: {
		...StyleSheet.absoluteFillObject,
		backgroundColor: "rgba(0, 0, 0, 0.6)",
		justifyContent: "center",
		alignItems: "center",
		zIndex: 5,
	},
	processingText: {
		color: FixedColors.onMedia,
		fontSize: 16,
		marginTop: 12,
		textShadowColor: "rgba(0, 0, 0, 0.5)",
		textShadowOffset: { width: 0, height: 1 },
		textShadowRadius: 2,
	},
	// #511 【設計】エラーオーバーレイスタイル
	errorOverlay: {
		...StyleSheet.absoluteFillObject,
		backgroundColor: "rgba(0, 0, 0, 0.6)",
		justifyContent: "center",
		alignItems: "center",
		zIndex: 5,
	},
	errorText: {
		color: FixedColors.onMedia,
		fontSize: 16,
		textShadowColor: "rgba(0, 0, 0, 0.5)",
		textShadowOffset: { width: 0, height: 1 },
		textShadowRadius: 2,
	},
});
