import React, { useState, useRef, useEffect, useCallback, useMemo } from "react";
import { LoadingIndicator } from "@/components/LoadingIndicator";
import { type Palette } from "@/constants/Palette";
import { useAppTheme, useThemedStyles } from "@/contexts/ThemeProvider";
import { View, Text, StyleSheet, TouchableOpacity, InteractionManager, Platform } from "react-native";
import { Navigation, RotateCw } from "lucide-react-native";
import MapView, { Region } from "@/components/MapView";
import type { PoiClickEvent } from "react-native-maps";
import { useLocationSearch } from "@/hooks/useLocationSearch";
import { useAPICall, type ApiError } from "@/hooks/useAPICall";
import { LocationAutocomplete } from "@/components/LocationAutocomplete";
import {
	type AutocompleteLocation,
	type CreateRestaurantResponse,
	type QueryRestaurantsByGooglePlaceIdResponse,
	type QueryMeSavedRestaurantsResponse,
	type QueryRestaurantsResponse,
	ErrorCode,
} from "@shared/api/v1/res";
import type {
	CreateRestaurantDto,
	QueryRestaurantsByGooglePlaceIdDto,
	QueryRestaurantsDto,
	QuerySavedRestaurantsDto,
} from "@shared/api/v1/dto";
import { useHaptics } from "@/hooks/useHaptics";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import i18n from "@/lib/i18n";
import { asApiList } from "@/lib/apiList";
import { useLogger } from "@/hooks/useLogger";
import MapViewClass from "react-native-maps";
import { isFoodAndDrinkPlaceForUser } from "@shared/utils/google_places_restaurant_type";
import { useSnackbar } from "@/contexts/SnackbarProvider";
import {
	RestaurantClusterMarker,
	RestaurantPinMarker,
	type RestaurantPinCluster,
} from "@/features/restaurantPicker/components/RestaurantPinMarkers";
import {
	clusterMapPins,
	isSameClusterViewport,
	regionForCluster,
	type ClusterViewport,
} from "@/features/map/clustering";
import {
	MAX_PICKER_MARKERS,
	NEARBY_PIN_FETCH_LIMIT,
	PICKER_FETCH_DEBOUNCE_MS,
	SAVED_PIN_FETCH_LIMIT,
	pinDetailLevelForRegion,
	radiusForRegion,
	type RestaurantPin,
} from "@/features/restaurantPicker/mapPins";
import { router, useFocusEffect, useLocalSearchParams, useNavigation } from "expo-router";
import {
	SavedRestaurantsSheet,
	SavedRestaurantsSheetHandle,
} from "@/features/restaurantPicker/components/SavedRestaurantsSheet";
import { PrimaryButton } from "@/components/PrimaryButton";
import { RewardSplitLine } from "@/features/rewards/components/RewardLine";
import { useRewardStores } from "@/features/rewards/hooks/useRewards";
import { useRewardFormat } from "@/features/rewards/lib/format";
import { useRestaurantStore } from "@/stores/useRestaurantStore";
import { useLocale } from "@/hooks/useLocale";
import { ScreenHeader } from "@/components/ScreenHeader";
import { INITIAL_REGION, REGION_JP } from "@/features/map/constants";
import { usePickedRestaurantStore } from "@/features/restaurantPicker/stores/usePickedRestaurantStore";

type SavedRestaurant = QueryMeSavedRestaurantsResponse["data"][number];

/**
 * レビュー投稿画面のレストラン選択マップ画面
 * - 地図上のPOIタップ or 検索バーからレストラン選択でレストラン作成＆詳細画面へ遷移
 * - 保存したお店を地図上にマーカー表示、カード表示
 */
/*
#1629（オーナー指摘）**「このエリアで再検索が重い。ピンが出てる数もめっちゃ多い」。**

## 直す前に測ったこと

- 「このエリアで再検索」1 回で描くマーカー: **API が返した件数そのまま**。
  `limit` を渡していなかったのでサーバ既定の 20 件が効いており、
  クライアント側の `slice(0, 40)` は一度も働いていなかった（＝ 上限が無いのと同じで、
  サーバの既定値が変われば黙って増える）。**表示域の外のピンも全部マーカーにしていた。**
- viewport を動かしたときの API 回数: `onRegionChangeComplete` **1 回につき 1 本**。
  デバウンスが無く、飛んでいるリクエストのキャンセルも無い（応答を捨てるだけなので、
  サーバ側の集計クエリは全部走り切る）。
- radius: `max(latitudeDelta, longitudeDelta) * 50000` を 50km で頭打ち。下限は無し。
  （#1629 後半で頭打ちは撤廃した。理由は `mapPins.ts` の `radiusForRegion` を参照）

## どう変えたか（大手の地図アプリの標準的な作りへ）

1. 画面の外のピンはマーカーにしない（間引き）
2. 重なるピンは 1 つの «数字の丸» へ畳む（クラスタ。`features/map/clustering.ts` を共用）
3. 同時に描く数に上限を置く（`MAX_PICKER_MARKERS`）
4. 引きでは点、寄りで店名つき（`pinDetailLevelForRegion`）
5. viewport 変更はデバウンスし、前のリクエストは `AbortController` で止める

数字と切り替えの基準は `features/restaurantPicker/mapPins.ts` に置き、テストで固定してある。
*/

export default function SelectRestaurantScreen() {
	/**
	 * #1375（3 巡目）`?mode=pick` — «お店を 1 件選んで戻る» モード。
	 *
	 * 食べたを記録（sns-import の統合フォーム）と SNS 取り込みの「地図からお店を選ぶ」が使う。
	 * このモードでは店舗詳細やレビュー画面へ **push しない**（ネイティブスタックが
	 * どんどん積まれる、と実機で指摘された）。選んだ結果を `usePickedRestaurantStore` に
	 * 置いて `router.back()` するだけである。既定（mode 無し）の挙動は従来どおり
	 */
	const { mode } = useLocalSearchParams<{ mode?: string }>();
	const isPickMode = mode === "pick";
	const { colors } = useAppTheme();
	const styles = useThemedStyles(createStyles);
	const { lightImpact } = useHaptics();
	// #1629 確認カードを画面下へ置くので、ホームバー等の安全域ぶん持ち上げる
	const insets = useSafeAreaInsets();
	const { logFrontendEvent } = useLogger();
	const { callBackend } = useAPICall();
	const { showSnackbar } = useSnackbar();
	const { locale, isJapanese } = useLocale();
	const navigation = useNavigation();
	const [searchQuery, setSearchQuery] = useState("");
	const [isLoadingRestaurantCreation, setIsLoadingRestaurantCreation] = useState(false);
	const { getLocationDetails, getCurrentLocation } = useLocationSearch();

	// #644 【設計】MapView のアニメーションを制御するための ref
	const mapRef = useRef<MapViewClass>(null);
	// 現在の地図の表示領域
	const currentRegion = useRef<Region>({
		latitude: 35.6762,
		longitude: 139.6503,
		latitudeDelta: 0.01,
		longitudeDelta: 0.01,
	});

	/*
	#1375（オーナー指示 8 巡目）**「お店を探す」ときは、保存したピンではなく
	アプリ内のお店データを、店名の文字付きで出す。**

	保存済みのピンだけが出ていたので、«まだ保存していない店を探す» という
	この画面本来の目的に対して、地図に何の手がかりも無かった。

	引くのは `GET /v1/restaurants/search`（**自前の restaurants テーブル**。
	Google Places は呼ばないので課金枠を消費しない — この endpoint 自身の申し送りにある）。

	⚠️ **上限を設ける。** マーカーは 1 個ごとにネイティブでビットマップになるので、
	無制限に置くと重くなり、低メモリ端末では落ちる（#1375 でマップ画面が実際に落ちた）。
	*/
	const [nearbyRestaurants, setNearbyRestaurants] = useState<QueryRestaurantsResponse>([]);

	/*
	#1629 **クラスタリングの単位になる表示域。**

	`onRegionChangeComplete` は指を離すたびに «新しいオブジェクト» を寄こす。そのまま
	state に入れると中身が同じでも参照が変わり、`useMemo` が外れて全マーカーが作り直される。
	`isSameClusterViewport` で «畳み方にも間引きにも影響しない変化» を吸収し、前の参照を保つ
	（判定の根拠は features/map/clustering.ts）。
	*/
	const [clusterViewport, setClusterViewport] = useState<ClusterViewport>(() => ({
		latitude: currentRegion.current.latitude,
		longitude: currentRegion.current.longitude,
		latitudeDelta: currentRegion.current.latitudeDelta,
		longitudeDelta: currentRegion.current.longitudeDelta,
	}));
	const updateClusterViewport = useCallback((region: Region) => {
		setClusterViewport((prev) =>
			isSameClusterViewport(prev, region)
				? prev
				: {
						latitude: region.latitude,
						longitude: region.longitude,
						latitudeDelta: region.latitudeDelta,
						longitudeDelta: region.longitudeDelta,
					},
		);
	}, []);

	/*
	#1629 **飛んでいる検索を止める / 連打の分をまとめる。**

	- `nearbyAbortRef`: 直前のリクエストの `AbortController`。新しい検索を始める前に必ず止める。
	  応答を捨てるだけ（旧実装の `requestId`）では、**サーバ側の集計クエリは全部走り切る**。
	- `nearbyDebounceRef`: 表示域の変化をまとめるタイマー。慣性スクロールの停止や
	  `animateToRegion` の着地でも `onRegionChangeComplete` は飛ぶので、
	  1 操作で複数本のリクエストが並んでいた。
	- `nearbyRequestRef`: 中断が間に合わなかった応答の追い越しを捨てる最後の砦（据え置き）。
	*/
	// #2280 報酬を重ねるエリア。店舗を取得した範囲と同じにし、取得のたびに変える
	const [rewardArea, setRewardArea] = useState<{ lat: number; lng: number; radius: number } | null>(null);
	const nearbyRequestRef = useRef(0);
	const nearbyAbortRef = useRef<AbortController | null>(null);
	const nearbyDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const fetchNearbyRestaurants = useCallback(
		async (region: Region) => {
			if (!isPickMode) return;
			// 前の検索はもう要らない。応答を待たずに止める
			nearbyAbortRef.current?.abort();
			const controller = new AbortController();
			nearbyAbortRef.current = controller;
			const requestId = ++nearbyRequestRef.current;
			setRewardArea({ lat: region.latitude, lng: region.longitude, radius: radiusForRegion(region) });
			try {
				const response = await callBackend<QueryRestaurantsDto, QueryRestaurantsResponse>("v1/restaurants/search", {
					method: "GET",
					requestPayload: {
						lat: region.latitude,
						lng: region.longitude,
						// 半径の決め方（見えている範囲の外接円 / 下限 200m）は mapPins.ts に理由付きで置いてある
						radius: radiusForRegion(region),
						/*
							  #1629 【修正】`limit` を明示する。渡していなかったのでサーバ既定の 20 件が
							  効いており、クライアント側の上限（旧 `slice(0, 40)`）は一度も働いていなかった。
							  取った件数をそのまま描くのではなく、**畳んでから** `MAX_PICKER_MARKERS` で切る。
							*/
						limit: NEARBY_PIN_FETCH_LIMIT,
					},
					signal: controller.signal,
				});
				// 追い越しを捨てる（指を離すたびに投げるので、古い応答が後から届きうる）
				if (requestId !== nearbyRequestRef.current) return;
				const list = asApiList(response);
				setNearbyRestaurants(list);
				/*
				#1629 【追加】**ピンの元になる件数を残す。**

				オーナー実機報告「お店を選ぶのマップピンが Android で映らない」を追ったとき、
				この経路には «成功したときのログ» が 1 つも無く、
				  - 0 件が返ってきた
				  - そもそも応答が返ってこなかった
				  - 返ったが描画されなかった
				の 3 つを実ログから区別できなかった。件数と半径を残せば次からは切り分けられる。
				*/
				logFrontendEvent({
					event_name: "nearby_restaurants_search_completed",
					error_level: "log",
					payload: {
						count: list.length,
						radius: radiusForRegion(region),
						lat: region.latitude,
						lng: region.longitude,
					},
				});
			} catch (error) {
				// 自分で止めたものは «失敗» ではない。ログにも出さない
				// （クライアントの 30 秒タイムアウトはここには来ない。`useAPICall` は
				//   `code: "network_error"` + `timedOut: true` を投げるので下の warn に落ちる）
				if ((error as ApiError | undefined)?.code === "aborted") return;
				// 地図の手がかりが出ないだけなので、画面は止めない（スナックバーも出さない）
				logFrontendEvent({
					event_name: "nearby_restaurants_search_error",
					error_level: "warn",
					payload: { error },
				});
			} finally {
				if (nearbyAbortRef.current === controller) nearbyAbortRef.current = null;
			}
		},
		[callBackend, isPickMode, logFrontendEvent],
	);

	/**
	 * 表示域が変わったときの取得。**まとめてから 1 本だけ投げる。**
	 *
	 * ⚠️ ここを «即時» に戻さないこと。`onRegionChangeComplete` は 1 回の操作で複数回飛ぶ。
	 */
	/*
	#1629 【設計】**同じ表示域なら投げ直さない。**

	オーナー実機で「この範囲で再検索」が 40 秒かかった件の真因は、この画面が
	投げるリクエストの «数» だった。実ログでは 30 秒間に近傍検索が 7 本走っており、
	SQL 自体は 28〜32 ms なのに app_ms が 41〜42 秒まで膨らんでいた。

	⚠️ **`AbortController` はサーバのクエリを止めない。** Node/Nest は切断を検知して
	   Prisma のクエリを中断しないので、ユーザーが諦めたリクエストも DB 接続を
	   占有し続ける。「前のを abort したから大丈夫」は成り立たない。

	`isSameClusterViewport` は «畳み方にも間引きにも影響しない変化» を吸収する判定で、
	クラスタの再計算（上の `updateClusterViewport`）が既に使っている。取得側にも同じ
	基準を当てれば、指が少し滑っただけの再取得が消える。

	⚠️ 「この範囲で再検索」ボタン（`searchSavedRestaurants`）にはこの間引きを入れない。
	   あれはユーザーが明示的に押したものなので、必ず投げ直す。
	*/
	const lastFetchedRegionRef = useRef<Region | null>(null);

	const scheduleNearbyFetch = useCallback(
		(region: Region) => {
			if (!isPickMode) return;
			if (nearbyDebounceRef.current) clearTimeout(nearbyDebounceRef.current);
			nearbyDebounceRef.current = setTimeout(() => {
				nearbyDebounceRef.current = null;
				const last = lastFetchedRegionRef.current;
				/*
				#2280 縦の範囲は比べない（倍率は横の範囲で分かる）。確認の帯を出すと地図の高さだけが変わる。
				ここで取り直すと、選んだ店舗が結果から外れて帯が消え、高さが戻ってまた取り直すことがある。
				*/
				if (last && isSameClusterViewport(last, { ...region, latitudeDelta: last.latitudeDelta })) return;
				lastFetchedRegionRef.current = region;
				void fetchNearbyRestaurants(region);
			}, PICKER_FETCH_DEBOUNCE_MS);
		},
		[fetchNearbyRestaurants, isPickMode],
	);

	// 画面を離れるときに、待っているタイマーと飛んでいるリクエストを両方片付ける
	useEffect(
		() => () => {
			if (nearbyDebounceRef.current) clearTimeout(nearbyDebounceRef.current);
			nearbyAbortRef.current?.abort();
		},
		[],
	);

	const handleRegionChangeComplete = useCallback(
		(region: Region) => {
			currentRegion.current = region;
			// 畳み方・間引きの基準は «指を離したときの表示域»。pan 中に畳み直すと重く、ピンが動いて見える
			updateClusterViewport(region);
			scheduleNearbyFetch(region);
		},
		[scheduleNearbyFetch, updateClusterViewport],
	);

	// #644 【設計】レストラン作成＆詳細画面へ遷移する関数（ストアにキャッシュ→ナビゲーション）
	// #525 【設計】エラーハンドリングを整備し、422/404/network_error 等を適切にスナックバーで通知
	/*
	 * #1671 【設計】**Google の値をそのまま自社データにしない。**
	 *
	 * 新規の店は、作る前に確認ページ（confirm-restaurant）へ回す。店ができるのは
	 * ユーザーが「この内容で登録」を押したときだけである。
	 *
	 * ⚠️ **既にある店は確認ページへ回さない。** 一度確認された店を毎回聞き直すのは
	 * ただの邪魔になるし、Google を叩く理由も無い。ここで先に自社 DB を引くのは
	 * そのためで、**この問い合わせは Google Places を使わない**（自社 DB を見るだけ）。
	 */
	const createAndOpenRestaurant = useCallback(
		async (googlePlaceId: string) => {
			setIsLoadingRestaurantCreation(true);
			try {
				const existing = await callBackend<
					QueryRestaurantsByGooglePlaceIdDto,
					QueryRestaurantsByGooglePlaceIdResponse | null
				>("v1/restaurants/by-google-place-id", {
					method: "GET",
					requestPayload: { googlePlaceId },
				});

				/*
				 * #1671 既存店でも **住所・国コードが空なら確認ページへ回す**。
				 *
				 * パイプライン製の 62 万行はここが空のままで、ユーザーが POI を押しても
				 * «既存店だからそのまま開く» 経路に入るため**永久に埋まらなかった**
				 * （チケット本文の指摘）。確認ページを通せば、そこで埋まる。
				 */
				const needsAddressConfirmation = !!existing && (!existing.address?.trim() || !existing.country_code?.trim());

				if (existing && !needsAddressConfirmation) {
					/*
					 * 既存店（住所も埋まっている）: 従来どおり `POST /v1/restaurants` を通す。
					 *
					 * ⚠️ **この POST は Google を 1 回も叩かない。** サーバは place_id で既存行を
					 *    見つけた時点で早期 return するので、追加の Place Details は発生しない。
					 *    それでも POST を通すのは、**meta（レビュー数・入札）が要る**ためである。
					 *    `by-google-place-id` は店の実体しか返さないので、これを省くと
					 *    #1451 の «upsert してから push»（遷移先が API を引き直さない）が崩れる。
					 */
					const response = await callBackend<CreateRestaurantDto, CreateRestaurantResponse>("v1/restaurants", {
						method: "POST",
						requestPayload: { googlePlaceId },
					});

					if (isPickMode) {
						usePickedRestaurantStore.getState().setPicked({
							restaurantId: response.restaurant.id,
							name: response.restaurant.name,
							restaurant: response.restaurant,
						});
						router.back();
						return;
					}

					useRestaurantStore.getState().upsert({ restaurant: response.restaurant, meta: response.meta });
					router.push({
						pathname: "/[locale]/restaurant/[restaurantId]",
						params: { locale, restaurantId: response.restaurant.id },
					});
					return;
				}

				// 新規、または住所が空の既存店: 確認ページへ。
				// ここではまだ 1 行も作らないし、既存店なら 1 行も書き換えない
				router.push({
					pathname: "/[locale]/(tabs)/my-dishes/confirm-restaurant",
					params: { locale, googlePlaceId, ...(isPickMode ? { pick: "1" } : {}) },
				});
			} catch (rawError: unknown) {
				const error = rawError as ApiError;

				// ネットワークエラー
				if (error.code === "network_error" || error.status === 0) {
					showSnackbar(i18n.t("Common.errors.network"));
				} else {
					showSnackbar(i18n.t("Common.errors.unexpected"));
				}

				logFrontendEvent({
					event_name: "poi_press_error",
					error_level: "error",
					payload: { error, googlePlaceId },
				});
			} finally {
				setIsLoadingRestaurantCreation(false);
			}
		},
		[callBackend, isPickMode, locale, logFrontendEvent, showSnackbar],
	);

	const handlePoiPress = useCallback(
		(event: PoiClickEvent) => {
			lightImpact();
			createAndOpenRestaurant(event.nativeEvent.placeId);
		},
		[createAndOpenRestaurant, lightImpact],
	);

	const handleCurrentLocation = useCallback(async () => {
		lightImpact();
		try {
			const { location } = await getCurrentLocation();
			const newRegion = {
				latitude: location.latitude,
				longitude: location.longitude,
				latitudeDelta: 0.01,
				longitudeDelta: 0.01,
			};
			currentRegion.current = newRegion;
			mapRef.current?.animateToRegion(newRegion, 1000);
		} catch (error) {
			logFrontendEvent({
				event_name: "MapCurrentLocationError",
				error_level: "error",
				payload: { error },
			});
		}
	}, [getCurrentLocation, lightImpact, logFrontendEvent]);

	// 画面フォーカスに連動して Sheet を開閉
	const [isSheetVisible, setIsSheetVisible] = useState(false);
	// 画面フォーカス状態を保持する ref
	const isFocusedRef = useRef(false);
	useFocusEffect(
		useCallback(() => {
			isFocusedRef.current = true;
			// #1375 実機確認（2 巡目）: 遷移アニメーションの最中に TrueSheet を present すると、
			// iOS でシートが **遷移前の画面の view controller に取り付く**ことがあり、
			// 「シートは見えているのにボタンが効かず、タップが背後の画面へ抜ける」状態になる
			// （実機で «モーダルのボタンが効かない» と指摘された症状）。
			// InteractionManager で遷移が終わってから present する
			const task = InteractionManager.runAfterInteractions(() => {
				if (isFocusedRef.current) setIsSheetVisible(true);
			});
			return () => {
				task.cancel();
				isFocusedRef.current = false;
				setIsSheetVisible(false);
			};
		}, []),
	);
	// #644 【設計】SavedRestaurantsSheet の ref
	const savedRestaurantsSheetRef = useRef<SavedRestaurantsSheetHandle>(null);
	useEffect(() => {
		const unsubscribe = navigation.addListener("beforeRemove", () => {
			// 戻り操作（ボタンでもスワイプでも）開始時に必ずシートを閉じる
			savedRestaurantsSheetRef.current?.dismiss();
			setIsSheetVisible(false);
		});

		return unsubscribe;
	}, [navigation]);

	// シート表示を安全に行う関数
	const safePresentSheet = useCallback(() => {
		if (!isFocusedRef.current) return;
		setIsSheetVisible(true);
	}, []);

	// #644 【設計】保存したお店の状態管理
	const [savedRestaurants, setSavedRestaurants] = useState<QueryMeSavedRestaurantsResponse["data"]>([]);
	const [activeRestaurantId, setActiveRestaurantId] = useState<string | null>(null);
	const [isLoadingSavedRestaurants, setIsLoadingSavedRestaurants] = useState(false);

	/*
	#1629 **飛んでいる «保存したお店» の検索を止める。**

	旧実装は `isLoadingSavedRestaurantsRef.current` が立っていたら **新しい検索を捨てて
	いた**。サーバが 8〜47 秒かかっていた（#1629 の真因。repository 側のコメント参照）ので、
	この間「このエリアで再取得」を押しても **何も起きない**（ローディングも進まない）。
	オーナーが実機で踏んだ «押しても遅い・反応しない» はこれも含む。

	`fetchNearbyRestaurants` と同じ作法へ揃える。前の検索は AbortController で止め、
	新しい検索を必ず 1 本投げる。中断は «失敗» ではないので、`code: "aborted"` は
	スナックバーもエラーログも出さずに黙って捨てる。
	*/
	const savedAbortRef = useRef<AbortController | null>(null);
	// 画面を離れるときに飛んでいる検索を片付ける（`fetchNearbyRestaurants` と同じ）
	useEffect(() => () => savedAbortRef.current?.abort(), []);

	// #644 【設計】保存したお店を現在地で検索
	const searchSavedRestaurants = useCallback(
		async (region: Region) => {
			// 前の検索はもう要らない。応答を待たずに止める（サーバ側の集計も打ち切られる）
			savedAbortRef.current?.abort();
			const controller = new AbortController();
			savedAbortRef.current = controller;
			if (!isPickMode) {
				setRewardArea({ lat: region.latitude, lng: region.longitude, radius: radiusForRegion(region) });
			}

			lightImpact();
			setIsLoadingSavedRestaurants(true);

			// 保存したお店の検索後に必ずシートを開く
			safePresentSheet();
			try {
				const response = await callBackend<QuerySavedRestaurantsDto, QueryMeSavedRestaurantsResponse>(
					"v1/users/me/saved-restaurants",
					{
						method: "GET",
						requestPayload: {
							lat: region.latitude,
							lng: region.longitude,
							// 半径の決め方（見えている範囲の外接円 / 下限 200m）とその経緯は mapPins.ts の radiusForRegion
							radius: radiusForRegion(region),
							limit: SAVED_PIN_FETCH_LIMIT,
						},
						signal: controller.signal,
					},
				);

				// #1561 API が 200 で «data の無い本文» を返すと、次のレンダーの .map で
				// 画面ごと ErrorBoundary へ落ちていた（throw は try の外なので catch できない）
				const list = asApiList(response.data);
				setSavedRestaurants(list);
				setActiveRestaurantId(null);
				// #1629 取り直した範囲でクラスタも畳み直す（地図は動いていないので通常は同じ参照が返る）
				updateClusterViewport(region);
			} catch (error) {
				// 自分で止めたものは «失敗» ではない。文言もログも出さない
				if ((error as ApiError | undefined)?.code === "aborted") return;
				/*
					#1629 【設計】**30 秒のタイムアウトは «通信に失敗» とは別の文言を出す。**

					オーナー報告「このエリアで再取得でピンが表示されない」の正体は、
					サーバが 8〜47 秒かかってクライアントが 30 秒で中断していたことだった
					（dev 実測: api_call_timeout → saved_restaurants_search_error / raw: AbortError）。
					このとき出ていたのは «保存したお店の取得に失敗しました» だけで、
					**ユーザーには «壊れた» としか見えない**。

					タイムアウトのときに端末側で打てる手は «範囲を狭めてもう一度» しかないので、
					それを名指しで出す。圏外・回線断（timedOut ではない network_error）は
					従来どおりの文言のままにする（そちらで «範囲を狭めて» と言っても無意味）。

					⚠️ 直前に取れていたピンは **消さない**。ここで setSavedRestaurants([]) すると、
					   «拡大したら全部消えた» になって状況がさらに悪くなる。
				*/
				const timedOut = (error as ApiError | undefined)?.timedOut === true;
				showSnackbar(
					i18n.t(
						timedOut ? "SelectRestaurant.fetchSavedRestaurantsTimeout" : "SelectRestaurant.fetchSavedRestaurantsError",
					),
				);
				logFrontendEvent({
					event_name: "saved_restaurants_search_error",
					error_level: "error",
					payload: { error, timedOut },
				});
			} finally {
				if (savedAbortRef.current === controller) savedAbortRef.current = null;
				setIsLoadingSavedRestaurants(false);
			}
		},
		[callBackend, isPickMode, lightImpact, logFrontendEvent, showSnackbar, safePresentSheet, updateClusterViewport],
	);

	// #644 【設計】保存したお店のマーカー押下時の処理（ストア upsert → 遷移）
	/*
	#1375（オーナー指示 8 巡目）アプリ内のお店ピンを押したとき。

	**1 回目で選択、2 回目で確定**（保存済みピンと同じ作法）にする。
	いきなり確定すると、地図を触っていて指が当たっただけで記録の店が決まってしまう。
	*/
	/*
	#1629 **選択中の店舗は ref からも読む。**

	マーカーの `onPress` を `activeRestaurantId`（state）に依存させると、1 件選ぶたびに
	ハンドラの identity が変わり、**画面に出ている全マーカーへ新しい props が流れる**。
	View Marker はネイティブでビットマップになるので、そのたびに全部が焼き直しの対象になる。
	ハンドラは «押されたときに最新の選択を読む» 形にして、identity を固定する。
	*/
	const activeRestaurantIdRef = useRef<string | null>(null);
	useEffect(() => {
		activeRestaurantIdRef.current = activeRestaurantId;
	}, [activeRestaurantId]);

	const handleNearbyRestaurantMarkerPress = useCallback(
		(item: QueryRestaurantsResponse[number]) => {
			lightImpact();
			if (activeRestaurantIdRef.current === item.restaurant.id) {
				usePickedRestaurantStore.getState().setPicked({
					restaurantId: item.restaurant.id,
					name: item.restaurant.name,
					restaurant: item.restaurant,
				});
				router.back();
				return;
			}
			setActiveRestaurantId(item.restaurant.id);
		},
		[lightImpact],
	);

	const handleSavedRestaurantMarkerPress = useCallback(
		(restaurant: SavedRestaurant) => {
			lightImpact();

			// すでにアクティブなら確定（pick モードは選択して戻る / 通常は詳細画面へ）
			if (activeRestaurantIdRef.current === restaurant.restaurant.id) {
				if (isPickMode) {
					usePickedRestaurantStore.getState().setPicked({
						restaurantId: restaurant.restaurant.id,
						name: restaurant.restaurant.name,
						restaurant: restaurant.restaurant,
					});
					router.back();
					return;
				}
				// ストアに upsert
				const { upsert } = useRestaurantStore.getState();
				upsert({
					restaurant: restaurant.restaurant,
					meta: restaurant.meta,
				});

				router.push({
					pathname: "/[locale]/restaurant/[restaurantId]",
					params: { locale, restaurantId: restaurant.restaurant.id },
				});
				return;
			}

			// アクティブ更新（スクロールはシート側で active ID を監視して同期）
			setActiveRestaurantId(restaurant.restaurant.id);
		},
		[isPickMode, lightImpact, locale],
	);

	/**
	 * 地図のピンを押したときの唯一の入口。**identity を固定する**（上の申し送り参照）。
	 *
	 * pick モードは «アプリ内のお店»、それ以外は «保存したお店» を出しているので、
	 * どちらのピンかはモードで決まる。
	 */
	const handlePinPress = useCallback(
		(pin: RestaurantPin) => {
			if (isPickMode) {
				handleNearbyRestaurantMarkerPress(pin as QueryRestaurantsResponse[number]);
				return;
			}
			handleSavedRestaurantMarkerPress(pin as SavedRestaurant);
		},
		[handleNearbyRestaurantMarkerPress, handleSavedRestaurantMarkerPress, isPickMode],
	);

	/**
	 * 畳んだ丸を押したら «もう一段ほどく»。中のピンの外接矩形へ寄せる
	 * （my-dishes の Map と同じ作法。`regionForCluster`）。
	 */
	const handleClusterPress = useCallback(
		(cluster: RestaurantPinCluster) => {
			lightImpact();
			const region = regionForCluster(cluster);
			currentRegion.current = region;
			updateClusterViewport(region);
			mapRef.current?.animateToRegion(region, 400);
		},
		[lightImpact, updateClusterViewport],
	);

	// #644 【設計】保存したお店のカード押下時の処理（ボタン以外）（ストア upsert → 遷移）
	const handleSavedRestaurantCardPress = useCallback(
		(restaurant: SavedRestaurant) => {
			lightImpact();
			setActiveRestaurantId(restaurant.restaurant.id);

			if (isPickMode) {
				usePickedRestaurantStore.getState().setPicked({
					restaurantId: restaurant.restaurant.id,
					name: restaurant.restaurant.name,
					restaurant: restaurant.restaurant,
				});
				router.back();
				return;
			}

			// ストアに upsert
			const { upsert } = useRestaurantStore.getState();
			upsert({
				restaurant: restaurant.restaurant,
				meta: restaurant.meta,
			});

			router.push({
				pathname: "/[locale]/restaurant/[restaurantId]",
				params: { locale, restaurantId: restaurant.restaurant.id },
			});

			logFrontendEvent({
				event_name: "saved_restaurant_card_press",
				error_level: "log",
				payload: { restaurant_id: restaurant.restaurant.id },
			});
		},
		[isPickMode, lightImpact, logFrontendEvent, locale],
	);

	// #644 【設計】保存したお店カードの「写真・動画を投稿」ボタン押下時の処理（ストア upsert → レビュー画面遷移）
	const handleSavedRestaurantReviewPress = useCallback(
		(restaurant: SavedRestaurant) => {
			lightImpact();

			// ストアに upsert
			const { upsert } = useRestaurantStore.getState();
			upsert({
				restaurant: restaurant.restaurant,
				meta: restaurant.meta,
			});

			// レビュー投稿画面へ直接遷移
			router.push({
				pathname: "/[locale]/restaurant/[restaurantId]/review",
				params: { locale, restaurantId: restaurant.restaurant.id },
			});

			logFrontendEvent({
				event_name: "saved_restaurant_review_button_press",
				error_level: "log",
				payload: { restaurant_id: restaurant.restaurant.id },
			});
		},
		[lightImpact, logFrontendEvent, locale],
	);

	// Map ready 後に pendingRegionRef に保存された region があれば移動させる
	const [mapReady, setMapReady] = useState(false);
	const pendingRegionRef = useRef<Region | null>(null);
	useEffect(() => {
		if (!mapReady) return;

		const region = pendingRegionRef.current;
		if (!region) return;

		mapRef.current?.animateToRegion(region, 1); // 1msで“delta含め確定”させる
		pendingRegionRef.current = null;
	}, [mapReady]);

	const initialRegion = useMemo<Region>(() => (isJapanese ? REGION_JP : INITIAL_REGION), [isJapanese]);
	const didInitRef = useRef(false);
	// 初期表示時の現在地取得＆保存店検索
	useEffect(() => {
		if (didInitRef.current) return;
		didInitRef.current = true;

		let cancelled = false;

		const init = async () => {
			logFrontendEvent({
				event_name: "screen_view",
				error_level: "log",
				payload: { screen: "review_select_restaurant" },
			});

			try {
				if (isJapanese) {
					pendingRegionRef.current = REGION_JP;
					currentRegion.current = REGION_JP;
					mapRef.current?.animateToRegion(REGION_JP, 1000);
					await searchSavedRestaurants(REGION_JP);
					return;
				}

				const { location } = await getCurrentLocation();
				if (cancelled) return;

				const newRegion = {
					latitude: location.latitude,
					longitude: location.longitude,
					latitudeDelta: 0.01,
					longitudeDelta: 0.01,
				};

				pendingRegionRef.current = newRegion;
				currentRegion.current = newRegion;
				mapRef.current?.animateToRegion(newRegion, 1000);
				await searchSavedRestaurants(newRegion);
			} catch (error) {
				if (cancelled) return;
				pendingRegionRef.current = REGION_JP;
				currentRegion.current = REGION_JP;
				mapRef.current?.animateToRegion(REGION_JP, 1000);
				await searchSavedRestaurants(REGION_JP);
			}
		};

		init();
		return () => {
			cancelled = true;
		};
	}, [getCurrentLocation, isJapanese, logFrontendEvent, searchSavedRestaurants]);

	// #644 【設計】オートコンプリート選択時の処理
	const handleAutocompleteSelect = useCallback(
		async (prediction: AutocompleteLocation) => {
			lightImpact();
			if (isFoodAndDrinkPlaceForUser(prediction)) {
				// 飲食店カテゴリの場合はレストラン作成＆詳細表示
				createAndOpenRestaurant(prediction.place_id);
			} else {
				// 一般の場所の場合は地図移動のみ
				try {
					const { location } = await getLocationDetails(prediction);
					const newRegion = {
						latitude: location.latitude,
						longitude: location.longitude,
						latitudeDelta: 0.01,
						longitudeDelta: 0.01,
					};
					currentRegion.current = newRegion;
					mapRef.current?.animateToRegion(newRegion, 1000);
					setSearchQuery("");
					// エリア選択時にそのエリアで保存したお店を検索
					searchSavedRestaurants(newRegion);
				} catch (error) {
					logFrontendEvent({
						event_name: "MapSearchError",
						error_level: "error",
						payload: { error, prediction },
					});
				}
			}
		},
		[createAndOpenRestaurant, getLocationDetails, lightImpact, logFrontendEvent, searchSavedRestaurants],
	);

	/*
	#1629 **地図に出すものを «取得した全件» から «いま見える範囲の、畳んだあとの上限内» へ変える。**

	直す前は、取得した配列をそのまま 1 件 1 マーカーで描いていた（下の 3 つが全部無かった）。

	  1. 間引き … 表示域の外のピンもマーカーにしていた
	  2. クラスタ … 重なって読めないピンがそのまま並んでいた
	  3. 上限 … 描く数に天井が無かった（サーバ既定の 20 件に暗黙に依存）

	`clusterMapPins` が 3 つをまとめて行う（features/map/clustering.ts）。畳む単位は
	**指を離したときの表示域**（`clusterViewport`）で、pan で毎フレーム畳み直さない。

	#1375（オーナー指示 8 巡目）**pick モードはアプリ内のお店（店名つき）を出す。**
	それ以外（この画面を単体で開く経路）は従来どおり «保存したお店» を出す。
	*/
	const pins = useMemo<RestaurantPin[]>(
		() => (isPickMode ? nearbyRestaurants : savedRestaurants),
		[isPickMode, nearbyRestaurants, savedRestaurants],
	);
	// #2280 店舗の一覧と地図に重ねる報酬。取得できない場合は空のままで、画面は変わらない
	const rewardStores = useRewardStores(rewardArea !== null, rewardArea);
	const rewards = useMemo(
		() => new Map(rewardStores.map(({ restaurant, reward }) => [restaurant.id, reward])),
		[rewardStores],
	);
	const rewardFormat = useRewardFormat();
	const clusters = useMemo(
		() => clusterMapPins(pins, clusterViewport, { maxRendered: MAX_PICKER_MARKERS }),
		[pins, clusterViewport],
	);

	/*
	#1629【オーナー実機報告 → 指示】「店ピンを二度押さないと反映されない」。

	## なぜ 2 回なのか（この仕様は残す）

	#1375 8 巡目のオーナー指示で **1 回目は選択・2 回目で確定**にした。地図を触っていて
	指が当たっただけで «記録するお店» が決まってしまうのを防ぐためである。

	## ではなぜ «反映されない» と見えたのか

	1 回目に起きることが **ピンの色が変わるだけ**だったからである。地図上の小さな印の色が
	変わっても «選ばれた» と読めないし、下のシートが畳まれていれば行が選ばれたことも見えない。
	つまり «1 回目が無反応に見える» のであって、2 回押す作法そのものが問題ではない。

	そこで **1 回目で «選んだ店の名前と「このお店にする」» を画面に出す**。
	押す対象が言葉で出るので、指が当たっただけの誤爆は «出ただけ» で終わり、
	決めたい人は 1 タップで確定できる。オーナーの «推奨で» はこれ。
	*/
	const selectedPin = useMemo(
		() => (activeRestaurantId === null ? null : (pins.find((pin) => pin.restaurant.id === activeRestaurantId) ?? null)),
		[activeRestaurantId, pins],
	);
	const showsPickConfirm = isPickMode && selectedPin !== null;
	const [headerHeight, setHeaderHeight] = useState(0);
	/*
	引きでは «点»、寄りで «写真 + 店名»。ラベルは引くと重なって読めなくなるうえ、
	ビットマップだけが増える。大手の地図アプリと同じ切り替え（基準は mapPins.ts）。
	*/
	const pinDetail = useMemo(() => pinDetailLevelForRegion(clusterViewport), [clusterViewport]);

	/*
	#1629【オーナー実機報告】「食べたを記録のお店を選ぶのマップピンが Android で映らない」。

	**推測で描画を直す前に、«何本描こうとしているのか» をログへ出す。**
	いまは «0 本なのか / 描いているのに見えないのか» を分ける材料がどこにも無い。

	コードを読んで分かっている前提（原因の断定ではない）:
	- 日本語ユーザーはこの画面を **必ず日本全体（REGION_JP / delta 20）** で開く
	  （初期化 useEffect の isJapanese 分岐。理由のコメントはファイル作成時から無い）
	- `pinDetailLevelForRegion` は引きでは «点» を返すので、その縮尺のピンは点になる
	- Android のバブルは 37px 上限・尻尾なし、iOS は 48px + 尻尾
	  （`AvatarBubbleMarker` のコメント。Android の Marker children がクリップされるため）

	pins / clusters / detail / delta が実データで揃えば、
	«全国表示で点になっているだけ» なのか «本当に描けていない» のかを判定できる。
	*/
	useEffect(() => {
		logFrontendEvent({
			event_name: "restaurant_picker_markers_rendered",
			error_level: "log",
			payload: {
				pins: pins.length,
				clusters: clusters.length,
				detail: pinDetail,
				isPickMode,
				latitudeDelta: clusterViewport.latitudeDelta,
				longitudeDelta: clusterViewport.longitudeDelta,
				platform: Platform.OS,
				osVersion: String(Platform.Version),
			},
		});
	}, [pins.length, clusters.length, pinDetail, isPickMode, clusterViewport, logFrontendEvent]);

	/*
	#1375（実機: マップの重さ）**マーカー配列を memo で固定する。**

	素の `.map` だと、検索文字を 1 文字打つ・シートの開閉といった **マーカーと無関係な
	state 更新のたびに**、全マーカーへ新しい `coordinate`（毎回新しいオブジェクト）と
	新しい `onPress`（毎回新しい関数）が流れる。View Marker はネイティブでビットマップに
	なるので、props が変わるたびに焼き直しの対象になる。

	#1629 それでも `activeRestaurantId` が変わると配列は作り直される（依存に入っているため）。
	**要になるのは «作り直された要素の props が前と同じ参照か» の方**である。
	座標オブジェクトと onPress のクロージャは `RestaurantPinMarker` の内側で作るので、
	選択が変わっても props が実際に変わるのは «選択が外れた 1 件と、選ばれた 1 件» だけ。
	残りは `React.memo` が止める。
	*/
	const markers = useMemo(
		() =>
			clusters.map((cluster) => {
				const reward = rewards.get(cluster.pins[0].restaurant.id);
				return cluster.pins.length === 1 ? (
					<RestaurantPinMarker
						key={cluster.id}
						cluster={cluster}
						/*
						#1629【オーナー確定】**«食べたい / 食べた» のマップと同じ構成にする。**

						オーナー実機報告「お店を選ぶのマップピンが Android で映らない」。
						あちら（`MyDishesMapView`）は `AvatarBubbleMarker`（丸だけ）で **実機で出ている**。
						こちらだけが «丸 + 店名 2 行» の別構成（`RestaurantLabelMarker`）で、
						そこだけが映らないという報告だった。オーナー指示で構成を揃える。

						⚠️ **ピンから店名が消える**（丸の写真だけになる）。#1375 8 巡目は
						   «押すまでどの店か分からない» を理由に店名を載せたが、
						   **そもそも映らないより出るほうが先**という判断。店名は押したときと
						   下部の «保存したお店» シートで読める。
						*/
						appearance="avatar"
						detail={pinDetail}
						isActive={activeRestaurantId === cluster.pins[0].restaurant.id}
						label={reward ? rewardFormat.pin(reward) : undefined}
						onPress={handlePinPress}
					/>
				) : (
					<RestaurantClusterMarker key={cluster.id} cluster={cluster} onPress={handleClusterPress} />
				);
			}),
		[activeRestaurantId, clusters, handleClusterPress, handlePinPress, pinDetail, rewardFormat, rewards],
	);

	return (
		<View style={styles.container}>
			{/* Map */}
			<MapView
				ref={mapRef}
				// #1629 Detox から «地図が出たか» を待つための口。実機の録画で
				// 「このエリアで再検索」の所要時間を測るのに要る（e2e-mobile の perf spec）
				testID="select-restaurant-map"
				// #2280 帯の分だけ下を縮めるときは、見出しに隠れている上も縮める。地図の中心が画面上で動かず、押したピンがずれにくい
				style={showsPickConfirm ? { ...styles.map, marginTop: headerHeight } : styles.map}
				initialRegion={initialRegion}
				onMapReady={() => setMapReady(true)}
				onRegionChangeComplete={handleRegionChangeComplete}
				onPoiClick={handlePoiPress}>
				{/* #644 【設計】保存したお店のマーカー表示 */}
				{markers}
			</MapView>

			{/* Loading Indicator */}
			{isLoadingRestaurantCreation && (
				<View style={styles.loadingOverlay}>
					<LoadingIndicator size="large" />
				</View>
			)}

			{/* 🔹上部 UI レイヤー（ヘッダー＋検索＋ボタン） */}
			<View
				style={[styles.topOverlay]}
				pointerEvents="box-none" // 余白部分は Map をタッチ可能にする
			>
				{/* #644 【設計】画面タイトル with 戻るボタン */}
				<View onLayout={(event) => setHeaderHeight(event.nativeEvent.layout.height)}>
					<ScreenHeader
						title={i18n.t(isPickMode ? "SelectRestaurant.pickTitle" : "SelectRestaurant.title")}
						onPressBack={() => {
							lightImpact();
							router.back();
						}}
					/>
				</View>

				{/* #1375 実機確認: 検索窓は 1 本だけにする。
				    以前は #1398 PR6 の店名検索（自前 restaurants テーブル）と、この
				    Places の検索の 2 本が縦に並んでいて、どちらに何を打てばよいか分からなかった。
				    店名検索の部品自体（`RestaurantNameSearch`）は消していない。

				    ⚠️ この 1 本は «エリア専用» ではない（2 巡目の指摘「保存してないお店が見れない」）。
				    `handleAutocompleteSelect` は候補が飲食店なら `createAndOpenRestaurant` へ、
				    そうでなければ地図移動 +（そのエリアの）保存済み検索へ振り分ける。つまり
				    **店名を打てば未保存の店もそのまま選べる**。プレースホルダを「エリアで検索」に
				    していたせいでその道が隠れていたので、「店名やエリアで検索」に戻す */}
				<View style={styles.searchContainer}>
					<LocationAutocomplete
						overlay
						value={searchQuery}
						onChangeText={setSearchQuery}
						onSelectSuggestion={handleAutocompleteSelect}
						onClear={() => setSearchQuery("")}
						placeholder={i18n.t("Map.placeholders.searchRestaurantsForReview")}
						renderInputRight={
							<TouchableOpacity
								style={styles.currentLocationButton}
								onPress={handleCurrentLocation}
								hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
								accessibilityRole="button"
								accessibilityLabel={i18n.t("Map.accessibility.useCurrentLocation")}
								testID="review-select-restaurant-current-location-button">
								<Navigation size={20} color={colors.textStrong} />
							</TouchableOpacity>
						}
					/>
				</View>

				{/* Search This Area button under LocationAutocomplete; map remains interactive on sides */}
				<View style={styles.searchButtonContainer}>
					<PrimaryButton
						onPress={() => searchSavedRestaurants(currentRegion.current)}
						testID="select-restaurant-search-this-area"
						label={i18n.t("SelectRestaurant.searchThisArea")}
						// #1375（5 巡目）「この範囲で再検索」は青（#357AFF）から主要文字色（#111827）へ。
						// #1509 でその 2 色をトークン化してある
						icon={<RotateCw size={16} color={colors.textPrimaryAlt} />}
						colors={[colors.surface, colors.surface]}
						labelStyle={{ color: colors.textPrimaryAlt, fontSize: 14 }}
						loading={isLoadingSavedRestaurants}
						loadingIndicatorType="native"
						nativeLoadingColor={colors.textPrimaryAlt}
					/>
				</View>
			</View>

			{/*
			#1629【オーナー指示】選んだ店の確認は **画面の下**へ置く。

			> 「このお店にする」ボタンは下部にして欲しい。

			最初は検索窓の下（上部）に出していたが、地図で店を探しているときの指は下にある。
			⚠️ **シートのぶん持ち上げない。** `SavedRestaurantsSheet` は `!isPickMode` のときしか
			   描かれないので、pick モードのこの帯と同時に画面へ出ることはない。
			#2280 影と角丸の浮いたカードにせず、画面の下端に固定した帯にする（docs/design-guidelines.md §3）。
			   安全域のぶんは、帯の中の余白で空ける。地図の下端には提供元の著作権の表示とロゴがあるため、
			   地図に重ねず、帯の高さだけ地図を縮める。
			*/}
			{showsPickConfirm && (
				<View
					style={[styles.pickConfirmBar, { paddingBottom: insets.bottom + 12 }]}
					testID="select-restaurant-pick-confirm">
					<View style={styles.pickConfirmText}>
						<Text style={styles.pickConfirmName} numberOfLines={1} ellipsizeMode="tail">
							{selectedPin.restaurant.name}
						</Text>
						<RewardSplitLine reward={rewards.get(selectedPin.restaurant.id)} />
					</View>
					<TouchableOpacity
						testID="select-restaurant-pick-confirm-button"
						style={styles.pickConfirmButton}
						onPress={() => handlePinPress(selectedPin as RestaurantPin)}
						accessibilityRole="button"
						accessibilityLabel={i18n.t("SelectRestaurant.pickConfirm")}>
						<Text style={styles.pickConfirmLabel}>{i18n.t("SelectRestaurant.pickConfirm")}</Text>
					</TouchableOpacity>
				</View>
			)}

			{/* Saved Restaurants BottomSheet

			    #1375（オーナー指示）**「お店を選ぶ」ときは出さない。**
			    記録の途中でこの画面へ来る人は «探している店» が決まっているので、
			    保存済みの一覧が下から出ても選択の役に立たず、地図と検索結果を隠すだけになる。
			    保存済みの店は地図上のピンとして見えているので、そこから選べる。

			    ⚠️ pick モード以外（この画面を単体で開く経路）では従来どおり出す。 */}
			{!isPickMode && (
				<SavedRestaurantsSheet
					ref={savedRestaurantsSheetRef}
					visible={isSheetVisible}
					showReviewButton={!isPickMode}
					savedRestaurants={savedRestaurants}
					isLoadingSavedRestaurants={isLoadingSavedRestaurants}
					activeRestaurantId={activeRestaurantId}
					rewards={rewards}
					onRestaurantCardPress={handleSavedRestaurantCardPress}
					onRestaurantReviewPress={handleSavedRestaurantReviewPress}
					onSnapToRestaurant={(restaurant) => setActiveRestaurantId(restaurant.restaurant.id)}
				/>
			)}
		</View>
	);
}

const createStyles = (c: Palette) =>
	StyleSheet.create({
		container: {
			flex: 1,
			backgroundColor: c.surface,
		},
		map: {
			flex: 1,
		},
		topOverlay: {
			position: "absolute",
			top: 0,
			left: 0,
			right: 0,
			zIndex: 100,
		},
		searchContainer: {
			marginTop: 8,
			marginHorizontal: 16,
		},
		currentLocationButton: {
			padding: 16,
			borderLeftWidth: 0.5,
			borderLeftColor: c.border,
		},
		searchButtonContainer: {
			marginTop: 8,
			alignItems: "center",
		},
		// #1629 1 回目のタップで出る確認の帯。地図の下に並べ、地図に接する側にだけ罫線を引く
		pickConfirmBar: {
			flexDirection: "row",
			alignItems: "center",
			gap: 12,
			paddingHorizontal: 16,
			paddingTop: 12,
			backgroundColor: c.surface,
			borderTopWidth: 1,
			borderTopColor: c.borderMuted,
		},
		pickConfirmText: { flex: 1 },
		pickConfirmName: {
			fontSize: 15,
			fontWeight: "700",
			color: c.textPrimary,
		},
		pickConfirmButton: {
			paddingHorizontal: 14,
			paddingVertical: 8,
			borderRadius: 12,
			backgroundColor: c.ctaBackground,
		},
		pickConfirmLabel: {
			fontSize: 14,
			fontWeight: "700",
			color: c.ctaLabel,
		},
		loadingOverlay: {
			position: "absolute",
			top: 0,
			left: 0,
			right: 0,
			bottom: 0,
			justifyContent: "center",
			alignItems: "center",
			backgroundColor: "rgba(0, 0, 0, 0.3)",
			zIndex: 20,
		},
	});
