/*
このファイルの責務
- my-dishes の全画面 Feed の **1 スコープぶん**を描く。スコープは «1 店舗» / «1 日» /
  «一覧のセル 1 つ»（#1629）のいずれか。前 2 つは中に複数の記録があり横で送れるが、
  一覧由来は 1 ページ = 1 件で、送れる先が縦にしか無い。
- 中身は `app/[locale]/(tabs)/my-dishes/feed.tsx` にあったものをそのまま移したものである。
  ルートを横スクロール（前後のスコープ）にするため、1 ページを部品として切り出した。

#1397 (PR4/5) 設計 (2/2) §9-2 の判断はすべてそのまま生きている。以下は移設前の説明。

## R1（最重要）**`initialIndex` ではなく `itemKey` を受ける**

index を URL に載せてはいけない。Sheet / リストの並びと Feed の並びが一致する保証が無く、
1 件ずれた瞬間に別の料理が開くからである（設計 (1/2) §3 / R1）。位置は必ず
`dish_media.id`（写真のある記録）か `MyDishItem.key`（写真の無い記録）で決める。

#1752 まで Feed の並びは «`dish_media.id` を持つ行だけ» だった。いまは **記録の列**であり、
写真の無い記録も 1 ページとして並ぶ（下の「#1752」の節）。

## `MyDishItem` から `DishMediaEntry` を合成しない（設計 (1/2) §2-3）

`MyDishItem` は `myReview`（自分の 1 件）しか持たず `DishMediaEntry.dish_reviews`（全ユーザー）が
無い。合成物を `useDishMediaEntriesStore` へ入れると、他画面も読む唯一のソース・オブ・トゥルースに
嘘の形が混ざる。必ず `GET /v1/dish-media?ids=` で引き直す。

## `DishMediaFeed` へは «足す» だけ（設計 (2/2) §10-1）

PR5 の contextual filter chips は、このページ側のオーバーレイとして載せている。現在表示中の
エントリは `DishMediaFeed` の既存 prop `onIndexChange` で拾うだけである。

#1752 で 1 つだけ prop を足した（`customPages`）。**渡さなければ何も変わらない**オプトインで、
店舗フィード・通知フィード・投稿フィード・検索結果は一切渡していない。
「あちらの振る舞いは不変」という §10-1 の約束は、この形で守っている。

## #1752 ページの単位は «メディア» ではなく «記録»

写真を消した記録（`dishMedia: null` / `isOwnMediaDeleted: true`）と写真なしの記録も
1 ページとして並べる。メディアだけで組むと、その記録が黙って落ちて
**Calendar の日付が «見つかりません»、Map の «3 件» がフィードでは 2 件**になっていた
（オーナー実機報告 2026-08-31）。中身は `MyDishOwnReviewPage`（グリッドのシートと同一部品）。

## #1375 実機確認: 閉じるボタンはここに置かない

閉じるボタンはルート側（横スクロールの外）に 1 つだけ置く。ページごとに持つと、
横スクロールの途中で 2 つ見えてしまう。
*/
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { asApiList } from "@/lib/apiList";
import { Platform, StyleSheet, Text, TouchableOpacity, View } from "react-native";
import { shallow } from "zustand/shallow";

import { LoadingIndicator } from "@/components/LoadingIndicator";
import { FixedColors, type Palette } from "@/constants/Palette";
import { useThemedStyles } from "@/contexts/ThemeProvider";
import DishMediaFeed from "@/features/dishMedia/components/DishMediaFeed";
import { MyDishesFeedChips } from "@/features/myDishes/components/MyDishesFeedChips";
import { MyDishOwnReviewPage } from "@/features/myDishes/components/MyDishOwnReviewPage";
import { myDishesFeedKey } from "@/features/myDishes/constants";
import { useMyDishesDateQuery } from "@/features/myDishes/hooks/useMyDishesDateQuery";
import { useMyDishesRestaurantQuery } from "@/features/myDishes/hooks/useMyDishesRestaurantQuery";
import { MY_DISHES_PAGE_SIZE, useMyDishesStore } from "@/features/myDishes/stores/useMyDishesStore";
import { useAPICall } from "@/hooks/useAPICall";
import i18n from "@/lib/i18n";
import { selectEntryByMediaId, selectIdsByKey, selectIsEmptiedByBlock, useDishMediaEntriesStore } from "@/stores/useDishMediaEntriesStore";
import type { QueryDishMediaByIdsDto } from "@shared/api/v1/dto";
import type { MyDishItem, QueryDishMediaByIdsResponse } from "@shared/api/v1/res";

/**
 * R5: クライアント側で `ids` を切る本数。`QueryDishMediaByIdsDto` は `ArrayNotEmpty` しか持たず
 * 件数上限が無い（`@ArrayMaxSize` の追加は既存の全呼び出し元に影響するので別 Issue）。
 * 1 店舗ぶんは 1 ページ（42 件）に収まるので、ページサイズと同じ値で切る。
 */
const MAX_FEED_IDS = MY_DISHES_PAGE_SIZE;

/** 参照を固定して、行が無いときの再レンダーを止める */
const EMPTY_ITEMS: MyDishItem[] = [];

/**
 * このページが «何で切られているか»。
 *
 * - `restaurant` … 1 店舗（Map のピンから）。中身はその店舗の記録すべて
 * - `date` … 1 日（Calendar の日付から）。中身はその日の記録すべて
 * - `item` … #1629 **一覧（グリッド）のセル 1 つ**。中身は **その 1 件だけ**。
 *   グリッドは店舗でも日でもグルーピングしていないので、まとめる単位が無い
 *   （オーナー指摘「お店でグルーピングしてるなら要らない。グリッドは上下だけ」）。
 *   #1761 `dishMediaId` は null を取る（写真の無い記録もこのスコープで開く）。
 *   `restaurantId` は直リンク・リロードで行を引き直すときだけ使う手がかり
 */
export type MyDishesFeedScope =
	| { kind: "restaurant"; restaurantId: string }
	| { kind: "date"; date: string }
	| { kind: "item"; itemKey: string; dishMediaId: string | null; restaurantId: string | null };

/**
 * スコープを `entriesKey` / ページャの key に使える 1 本の文字列へ畳む。
 *
 * ⚠️ #1629 `item` は **`itemKey`** で畳むこと（`dishMediaId` ではない）。一覧の行を一意に
 * 指すのは `itemKey` の方であり、ページャの `keyExtractor` の衝突を避ける根拠もそこにある。
 */
export const feedScopeId = (scope: MyDishesFeedScope): string =>
	scope.kind === "restaurant"
		? scope.restaurantId
		: scope.kind === "date"
			? `date:${scope.date}`
			: `item:${scope.itemKey}`;

export type MyDishesFeedPageProps = {
	scope: MyDishesFeedScope;
	/** 開いた位置の手がかり。横スクロールで «隣» のページには渡さない */
	itemKey?: string | null;
	dishMediaId?: string | null;
	/**
	 * いま前面に居るページか。
	 *
	 * ⚠️ `false` の間は **取得を始めない**。横スクロールの ±1 は「すぐ隣へ来るかもしれない」
	 * だけで、必ず見るとは限らない。相手は約 964MB の `dish_reviews` なので、
	 * 見えていないページのぶんまで先に投げない（設計 (2/2) §1-3 と同じ理由）。
	 */
	isActive: boolean;
	/**
	 * #1629 【修正】**進行方向の隣のページを、前面へ来る前に取っておく。**
	 *
	 * オーナー実機報告（2 巡目）: 「一覧から 1 個開いて **5 秒待って**下っていくと、
	 * ローディングが 1〜2 秒かかる」。
	 *
	 * 5 秒待っても速くならないのが手がかりだった。待っている間に何も起きていない、
	 * つまり **隣のページは «前面に来た瞬間» に初めて取得を始めていた**。
	 * `isActive` が false の間は
	 *   ① `useMyDishes*Query`（行）と
	 *   ② `entriesKey`（`GET /v1/dish-media?ids=`）
	 * の両方が null で止まるので、縦フリック 1 回につき **API 2 往復を待たされる**。
	 *
	 * ⚠️ 1 巡目に入れた «背景画像の先読み 前1/後2 → 前1/後4» はこれに効かない。
	 *    あれは `DishMediaFeed`（横＝同じ店舗の中）の画像の話で、
	 *    ここで待たされているのは **縦＝別の店舗のデータ取得**である。別物だった。
	 *
	 * だから «取得を始めない» の判断そのものを見直す。ただし丸ごと外さない
	 * （相手は約 964MB の `dish_reviews`）。**進行方向の 1 ページだけ**を、
	 * しかも {@link PREFETCH_DELAY_MS} だけ遅らせて取る。遅らせるのは、
	 * 前面のページの 2 往復を先に通すためである（API 側は `DB_POOL_MAX=1` で直列化される。
	 * docs/specs/database-connection-pool.md）。
	 */
	shouldPrefetch?: boolean;
	/**
	 * #2403 店舗・日付のページで、表示する投稿がブロックで 1 件も残らなくなったときに呼ぶ。
	 * 一覧由来のページ（`item`）は、ページャが並びから除くため呼ばない。
	 */
	onAllBlocked?: () => void;
};

/**
 * 隣のページの取得を始めるまでの待ち時間（ms）。
 *
 * 0 にしてはいけない。前面のページの取得と同時に投げると、API 側は
 * `DB_POOL_MAX=1` で直列化するため **前面の表示がむしろ遅くなる**。
 * 逆に長くしすぎると先読みの意味が無くなる（オーナーの操作は «5 秒待ってから送る»）。
 * 前面の 2 往復が始まるのを待てる最小限として 400ms を採る。
 */
const PREFETCH_DELAY_MS = 400;

// ⚠️ memo でくるむ（独立レビュー指摘）。外側ページャの `activeScopeIndex` が動くたびに
// マウント中の全ページが再レンダーされ、各ページの派生クエリ 2 本が再実行されていた
export const MyDishesFeedPage = React.memo(function MyDishesFeedPage({
	scope,
	itemKey = null,
	dishMediaId = null,
	isActive,
	shouldPrefetch = false,
	onAllBlocked,
}: MyDishesFeedPageProps) {
	const styles = useThemedStyles(createStyles);

	/*
	#1629 先読みの点火。`shouldPrefetch` が立ってから PREFETCH_DELAY_MS 後に取得を許す。

	⚠️ 一度立てたら下げない。下げると `entriesKey` が null へ戻り、取得済みの ids が
	   「まだ取っていない」ことになって、前面へ来たときに取り直しになる
	   （この巡回で 1 度踏んだ罠と同じ形。下の clearByKey のコメント参照）。
	*/
	const [prefetchArmed, setPrefetchArmed] = useState(false);
	useEffect(() => {
		if (prefetchArmed || !shouldPrefetch) return;
		const timer = setTimeout(() => setPrefetchArmed(true), PREFETCH_DELAY_MS);
		return () => clearTimeout(timer);
	}, [prefetchArmed, shouldPrefetch]);

	/** 取得してよいか。前面に居るか、進行方向の隣として先読みを許されたか */
	const shouldFetch = isActive || prefetchArmed;
	const restaurantId = scope.kind === "restaurant" ? scope.restaurantId : null;
	const date = scope.kind === "date" ? scope.date : null;
	/*
	#1629 【設計】**`item` スコープは行の取得を 1 回も挟まない。**

	`restaurant` / `date` は «そのスコープに何が属するか» を知らないので
	`GET /v1/users/me/dishes` で行を引き直す必要がある。対して `item` は、一覧が既に
	`dish_media.id` を握っていて、それを scope に載せて渡してくる。**引き直すものが無い**ので
	`restaurantId` も `date` も null のまま（= 派生クエリは動かない）にし、
	`GET /v1/dish-media?ids=<1 件>` だけでこのページを描く。
	*/
	const scopeMediaId = scope.kind === "item" ? scope.dishMediaId : null;
	const scopeItemKey = scope.kind === "item" ? scope.itemKey : null;
	const dishMediaIdParam = dishMediaId;
	// M-2: 1 店舗 43 件以上だと itemKey が指す行が取得済みの 1 ページ（42 件）に無いことがある。
	// 呼び出し元は必ず item.dishMedia.id を持っているので、そちらを同一性の根拠にする
	// （itemKey は残すが、位置は index ではなくこの id で決める）
	// #1629 `item` スコープは «開くべき 1 件» を scope 自身が持つ（URL の手がかりより優先する）。
	// 縦の隣のページには URL の `dishMediaId` は渡らないので、これが無いと隣が空になる
	const dishMediaIdFromParams =
		scopeMediaId ?? (typeof dishMediaIdParam === "string" && dishMediaIdParam.length > 0 ? dishMediaIdParam : null);

	const { callBackend } = useAPICall();

	// §9-2 手順 1: `restaurantId` + 共有フィルタで引き直す。Sheet と **同じ派生 queryKey** なので、
	// Sheet 経由で来たときはキャッシュに当たって 0 クエリで済む（§8-1）。
	// リスト経由 / web の直リンクではここが 1 本だけ飛ぶ（`dishes(restaurant_id)` →
	// `dish_reviews(user_id, dish_id)` の nested loop。§1-3）
	// #1375 実機確認: スコープに応じて派生クエリを選ぶ。**どちらも同じ `useMyDishesStore.byQuery`**
	// を別スライスとして引くので、store は増えていない（§8-1 の作法をそのまま踏襲）。
	// ⚠️ `shouldFetch` が false の間は `null` を渡して取得させない（見えていないページを先に取らない）。
	//    #1629 で «進行方向の隣 1 ページだけ» は先読みを許すようにした（shouldPrefetch の JSDoc）
	/*
	#1761 【設計】**`item` スコープの行は、まずストアから拾う。**

	グリッドから開いた直後は、その行が `useMyDishesStore.itemByKey` にまだ居る（一覧が取った
	ものがそのまま残っている）。写真の無い記録はクチコミ本文（`myReview`）が要るが、
	ここで拾えるなら **取得は 1 本も増えない**（シートが «押したのに読み込み中» を出さなかったのと同じ）。

	拾えないのは web の直リンク・リロードだけである。そのときだけ «その店舗の記録» を
	引き直して `itemKey` で選ぶ。行 1 件を key で引く API は無いのでこの形にしている
	（`restaurantId` はスコープが持っている。`feed.tsx` が URL / 一覧から詰める）。
	*/
	const rowFromStore = useMyDishesStore((state) => (scopeItemKey === null ? undefined : state.itemByKey[scopeItemKey]));
	/** 直リンクで «写真の無いページ» を開いたときだけ立つ。写真があるなら行は要らない */
	const needsRowFallback = scope.kind === "item" && scope.dishMediaId === null && rowFromStore === undefined;
	const restaurantQuery = useMyDishesRestaurantQuery(
		shouldFetch ? (scope.kind === "restaurant" ? restaurantId : needsRowFallback ? scope.restaurantId : null) : null,
	);
	const dateQuery = useMyDishesDateQuery(shouldFetch ? date : null);
	const {
		items: queryItems,
		queryKey: sheetQueryKey,
		error: rowsError,
		hasFetchedInitial: hasFetchedRowsRaw,
		refresh: refreshRows,
	} = scope.kind === "restaurant" || needsRowFallback ? restaurantQuery : dateQuery;

	/**
	 * このページが並べる «記録»。
	 *
	 * - `restaurant` / `date` … 派生クエリが返した行そのもの
	 * - `item`（#1761）… **その 1 行だけ**。ストアに居ればそれ、直リンクなら引き直した中から
	 *   `itemKey` で選ぶ。写真がある行はそもそも行が要らない（`dishMediaId` だけで描ける）ので、
	 *   拾えなくても空のままでよい
	 */
	const items = useMemo<MyDishItem[]>(() => {
		if (scope.kind !== "item") return queryItems;
		const row = rowFromStore ?? queryItems.find((item) => item.key === scope.itemKey) ?? null;
		return row === null ? EMPTY_ITEMS : [row];
	}, [queryItems, rowFromStore, scope]);
	/*
	#1629 `item` スコープには «行» が無い（上の scopeMediaId のコメント）。派生クエリへ null を
	渡しているので `hasFetchedInitial` は永遠に false であり、そのまま使うと
	**取得が始まっているのに «読み込み中» のまま**になる。

	代わりに `shouldFetch` をそのまま «行は揃った» と読む。false（まだ前面でも先読み対象でもない）
	のときに true にしてはいけない。すると `mediaIds` が空のまま «0 件 = 見つかりません» が
	縦フリックの途中に挟まる（#1375 実機確認 3 巡目で踏んだ罠と同じ形）。
	*/
	/*
	#1761 直リンクで写真の無いページを開いたときだけ、`item` スコープも «行の取得» を待つ。
	待たずに «揃った» と読むと、クチコミが届く前に 0 件（見つかりません）が一瞬出る。
	*/
	const hasFetchedRows = scope.kind === "item" ? (needsRowFallback ? hasFetchedRowsRaw : shouldFetch) : hasFetchedRowsRaw;

	// #1629 手順 2 も `shouldFetch` で開ける。ここを isActive のままにすると、
	// 行だけ先に取れて `GET /v1/dish-media?ids=` は前面へ来てから、になり先読みが半分しか効かない
	const entriesKey = useMemo(() => (shouldFetch ? myDishesFeedKey(feedScopeId(scope)) : null), [shouldFetch, scope]);

	// §9-2 手順 2: `dishMedia !== null` の行だけを ids にする。
	// ⚠️ 文字列へ畳んでから配列に戻すことで «中身が同じなら同じ参照» にしている。
	// `items` は `itemByKey` が更新されるたびに新しい配列になるため、そのまま effect の依存へ
	// 渡すと取得が何度も走る
	//
	// M-2: `dishMediaIdFromParams` がこのページの中に無ければ（1 店舗 43 件以上でページ外の記録を
	// タップした場面）先頭へ積む。位置（index）ではなく id そのものを ids に含めることで、
	// タップした料理を必ず取得できるようにする
	// ⚠️ `hasFetchedRows` を待つこと。待たずに `dishMediaIdFromParams` だけで signature を作ると、
	// 行がまだ 0 件のうちに «その 1 件だけ» で GET /v1/dish-media が飛び、行が届いたあとの
	// 本来の signature でもう一度飛ぶ（2 回叩く）
	const mediaIdsSignature = useMemo(() => {
		if (!hasFetchedRows) return "";
		const pageIds = items
			.map((item) => (item.dishMedia ? String(item.dishMedia.id) : null))
			.filter((id): id is string => id !== null)
			.slice(0, MAX_FEED_IDS);
		const ids =
			dishMediaIdFromParams !== null && !pageIds.includes(dishMediaIdFromParams)
				? [dishMediaIdFromParams, ...pageIds]
				: pageIds;
		return ids.join(",");
	}, [items, dishMediaIdFromParams, hasFetchedRows]);
	const mediaIds = useMemo(() => (mediaIdsSignature ? mediaIdsSignature.split(",") : []), [mediaIdsSignature]);

	/*
	#1752【オーナー実機報告 2026-08-31】**写真の無い記録もページとして並べる。**

	> カレンダーの 8/20 が「見つかりません」になる。マップは «食べた 3 件» なのに
	> フィードでは 2 件しか出てこず、フルーツポンチのクチコミが見れない

	真因は上の `mediaIdsSignature` である。**ページ列を «メディアの列» で組んでいた**ので、
	`dish_media` を消した記録（サーバは `dishMedia: null` / `isOwnMediaDeleted: true` で返す）が
	黙って落ちていた。落ちた結果、
	  - その日の記録がそれ 1 件だけなら 0 件 ＝「見つかりません」
	  - 店舗スコープなら «ピンの 3 件» と «フィードの 2 件» が食い違う
	となる。**行そのものは届いており、クチコミ本文も `myReview` に入っている**（描いていない
	だけだった）。

	そこでページ列を «記録の列» に変える。メディアを持たない記録は `MyDishItem.key`
	（`review:<uuid>` / `dish:<uuid>` の接頭辞付き。裸の uuid である `dish_media.id` とは
	絶対に衝突しない）を合成 id として置き、`MyDishOwnReviewPage` を描く。

	⚠️ クチコミを持たない行（«食べたい» の行）はページにしない。出しても白紙になる。
	*/
	const reviewOnlyItems = useMemo(
		() => (hasFetchedRows ? items.filter((item) => item.dishMedia === null && item.myReview !== null) : []),
		[hasFetchedRows, items],
	);
	const reviewOnlyItemByKey = useMemo(
		() => new Map(reviewOnlyItems.map((item) => [item.key, item])),
		[reviewOnlyItems],
	);
	/** 合成ページの id。中身が同じなら同じ参照にして、`DishMediaFeed` の再計算を止める */
	const reviewPageIdsSignature = useMemo(() => reviewOnlyItems.map((item) => item.key).join(","), [reviewOnlyItems]);
	const reviewPageIds = useMemo(
		() => (reviewPageIdsSignature ? reviewPageIdsSignature.split(",") : []),
		[reviewPageIdsSignature],
	);

	/**
	 * 記録の並び（写真あり・なしを混ぜた、一覧・Sheet で見えているのと同じ順）。
	 * ここが «横に送れる順» の正である。
	 */
	const orderedPageIds = useMemo(
		() => items.map((item) => (item.dishMedia ? String(item.dishMedia.id) : item.key)),
		[items],
	);

	/**
	 * R1 / M-2: «開くべき `dish_media.id`» を決める。index は URL から受け取らない。
	 * `dishMediaId` が渡っていればそれを直接使う（呼び出し元は必ず持っている）。無い呼び出し元
	 * （旧リンク等）だけ `itemKey` から取得済みページ内を探すフォールバックへ回す
	 */
	const targetMediaId = useMemo(() => {
		if (dishMediaIdFromParams !== null) return dishMediaIdFromParams;
		if (itemKey === null) return null;
		const target = items.find((item) => item.key === itemKey);
		return target?.dishMedia ? String(target.dishMedia.id) : null;
	}, [dishMediaIdFromParams, itemKey, items]);

	// ⚠️ `isLoading` はここで購読しない。取得中フラグは «二重送信の門番» としてのみ使うので、
	// effect の中で `getState()` から読む（購読すると effect の依存が揺れて決着を取りこぼす。
	// 下の #1629【35/40 再修正】のコメント）
	const { ids: feedIds, error: mediaError } = useDishMediaEntriesStore(
		selectIdsByKey(entriesKey ?? "", "dish_media"),
		shallow,
	);

	/**
	 * 「この `entriesKey` × この ids で 1 回引いた」ことの目印。
	 *
	 * ⚠️ `useDishMediaEntriesStore` の `hasFetchedInitialByKey` は **`fetchInitialByKey` 経路でしか
	 * 立たない**（`updateMediaIdsByKeyAsync` が通る `handleAsyncAction` は isLoading と error しか
	 * 触らない）。そのため成功後の再取得はこちらで止める必要がある。
	 * `requestedKeyRef` は投げた瞬間に立てて二重送信を防ぎ、**失敗したら取り消す**。
	 * 失敗後に再び叩かないことは（ref ではなく）下の `!error` ガードが受け持つ。
	 */
	const requestedKeyRef = useRef<string | null>(null);
	const [settledKey, setSettledKey] = useState<string | null>(null);
	/*
	#1629【35/40 再修正】再試行の合図。

	取得の effect の依存から `mediaError` を外した（下のコメント）ため、**«エラーが消えた»
	だけでは effect が動かなくなる**。再試行ボタンはキーもメディア ids も変えずに
	«もう 1 回だけ取り直す» ものなので、依存に載る値を 1 つ用意して明示的に回す。
	これを忘れると «失敗 → 再試行を押しても何も起きない» になる（外す前は
	`mediaError` の null 復帰が偶然その役をしていた）。
	*/
	const [retryNonce, setRetryNonce] = useState(0);
	const hydrationKey = useMemo(
		() => (entriesKey === null ? null : `${entriesKey}::${mediaIdsSignature}`),
		[entriesKey, mediaIdsSignature],
	);

	/**
	 * Q4（リーダー判断 (b)）: Feed セッション中に save の追加・解除が **起きたときだけ**、
	 * 閉じるときに店舗スコープの Sheet スライスだけを invalidate する。
	 *
	 * dirty フラグは «取得直後のサーバ値» と «閉じる直前のストア値» の差で判定する。
	 * `ActionButtons` は save を `useDishMediaEntriesStore.updateEntry` で楽観更新するので、
	 * `DishMediaFeed` にも `ActionButtons` にも手を入れずにここだけで観測できる。
	 * 押して戻した（＝正味の変化なし）ときは差が出ないので invalidate しない。
	 */
	const initialSavedRef = useRef<Record<string, boolean>>({});
	// 閉じるときに読む値。クリーンアップを `entriesKey` だけの依存に保つためミラーする
	const sheetQueryKeyRef = useRef<string | null>(null);
	sheetQueryKeyRef.current = sheetQueryKey;
	// m-3: 食べた記録の反映（ActionButtons → review-from-media）はここでは拾わない。
	// `items` はこの画面が取得した時点のスナップショットなので stale で、安く検知できない。
	// 正しい機構は #1398 PR4 が入れる `revision` bump 側で拾うこと（この PR のスコープ外）

	// §9-2 手順 3: `GET /v1/dish-media?ids=...` → `upsertDishMediaEntries` + `updateMediaIdsByKeyAsync`
	// （`posts.tsx` の作法）。
	// ⚠️ `!error` を必ず条件へ入れること。失敗すると `hasFetchedInitialByKey` は false のまま
	// `isLoadingByKey` が false へ戻るので（stores/useDishMediaEntriesStore.ts の handleAsyncAction）、
	// error を見ないと **失敗するたびに再取得して無限ループする**
	/*
	#1629【35/40 再修正】**`isLoadingMedia` / `mediaError` を依存に置かない。**

	置いていたせいで «決着した目印（`settledKey`）が永久に立たない» 状態になっていた。順序はこう:

	  1. `GET /v1/dish-media?ids=` が返る → `updateMediaIdsByKeyAsync` が
	     **同期的に `isLoadingByKey[key] = true` を立てる**（`handleAsyncAction` の頭）
	  2. `isLoadingMedia` が変わったので、この effect の依存が変わり **クリーンアップが走って
	     `cancelled = true`** になる
	  3. その直後に決着の `.then` が来るが、`cancelled` なので `setSettledKey` が呼ばれない
	  4. 再実行された effect は `requestedKeyRef.current === hydrationKey` で即 return するため、
	     **`settledKey` は二度と立たない**

	結果 `isHydratingMedia` が恒久的に true になる。件数がある間は隠れているが、
	**削除で 0 件になった瞬間に «永遠に回るスピナー» として表に出る**
	（オーナー実機報告「投稿を削除したら次の投稿が無限ローディング」）。
	web ハーネスで内部状態を出力して確認した: 削除の前から `settled=false` のままだった。

	`isLoadingMedia` / `mediaError` は **再実行のきっかけではなく、二重送信を防ぐ門番**でしか
	ないので、依存から外してその場でストアから読む。`cancelled` は本来の目的
	（unmount / キー変更後にストアへ書かない）にだけ効くようになる。
	*/
	useEffect(() => {
		if (entriesKey === null || hydrationKey === null || mediaIds.length === 0) return;
		if (requestedKeyRef.current === hydrationKey) return;
		const entriesState = useDishMediaEntriesStore.getState();
		if ((entriesState.isLoadingByKey[entriesKey] ?? false) || (entriesState.errorByKey[entriesKey] ?? null)) return;
		requestedKeyRef.current = hydrationKey;

		let cancelled = false;
		const { upsertDishMediaEntries, updateMediaIdsByKeyAsync } = useDishMediaEntriesStore.getState();

		callBackend<QueryDishMediaByIdsDto, QueryDishMediaByIdsResponse>("v1/dish-media", {
			method: "GET",
			requestPayload: { ids: mediaIds },
		}).then(
			(res) => {
				// M-1: 決着前に unmount されていたら、ストアには一切書かない。下の unmount 側の
				// `clearByKey` より «後» に決着すると、ここで書いたものが誰にも消されず残ってしまい、
				// 次に同じ店を開いたとき古い並びのまま固定される
				if (cancelled) return;
				/*
				#1561 と同じ理由でここも `asApiList` を通す。**成功ハンドラの中なので
				throw は unhandled rejection になり、しかも `requestedKeyRef` が既に立っている**ため
				二度と取り直されず、スピナーが固着する（200 は返るが `items` が無い応答で起きる）。
				0 件へ落とせば、通常どおり «空» の表示へ縮退する。
				*/
				const rows = asApiList(res.items);
				upsertDishMediaEntries(rows);
				// Q4: 取得直後のサーバ値を dirty 判定の基準に取る
				const snapshot: Record<string, boolean> = {};
				for (const item of rows) snapshot[String(item.dish_media.id)] = Boolean(item.dish_media.isSaved);
				initialSavedRef.current = snapshot;

				const fetchedIds = rows.map((item) => String(item.dish_media.id));
				// ⚠️ 並び順は **Sheet / リストで見えている順**（= `mediaIds`）に揃える。API の戻り順に
				// 任せると、`itemKey` / `dishMediaId` から引いた index が指す料理と実際の並びがずれる
				void updateMediaIdsByKeyAsync(entriesKey, Promise.resolve(fetchedIds), (_prev, ids) => {
					const fetched = new Set(ids);
					return mediaIds.filter((id) => fetched.has(id));
				}).then(() => {
					if (!cancelled) setSettledKey(hydrationKey);
				});
			},
			() => {
				if (cancelled) return;
				// 失敗は «未取得» に戻す。次に叩くかどうかは `!error` ガードだけが決める
				requestedKeyRef.current = null;
				// m-1: ストアの error 状態へも反映する（`mediaError` を非 null にして、再取得ループと
				// スピナー固着の両方を防ぐ）。専用の setError が無いので、失敗した promise を渡して
				// 既存のエラー経路（`handleAsyncAction` の catch）に載せる
				void updateMediaIdsByKeyAsync(
					entriesKey,
					Promise.reject(new Error("dish-media fetch failed")),
					(prevIds) => prevIds,
				).catch(() => {});
			},
		);

		return () => {
			cancelled = true;
		};
	}, [callBackend, entriesKey, hydrationKey, mediaIds, retryNonce]);

	// §9-2 手順 5: **本当の unmount** で `clearByKey`。その前に Q4 の dirty 判定を済ませる。
	//
	// ⚠️ 独立レビュー指摘（High）: 以前は依存を `[entriesKey]` にしていたが、`entriesKey` は
	// `isActive` が false になると null へ変わるため、**隣のページへフリックしただけ**で
	// クリーンアップが走って entry が消えていた。ところがページ自体は windowSize=3 で
	// 生き残るので `requestedKeyRef` は前の値のまま残り、戻ってきたとき
	// 「hydrationKey が同一 → 再取得スキップ → feedIds は消えたまま → 見つかりません」
	// になる（実機の縦フリック往復で再現）。エントリの破棄は unmount だけにすれば、
	// 往復のたびの `GET /v1/dish-media?ids=` 再送も同時に無くなる。
	// 「取得を始めない」ことは hooks へ null を渡す側（`isActive` 分岐）が既に担っている
	const lastEntriesKeyRef = useRef<string | null>(null);
	useEffect(() => {
		if (entriesKey !== null) lastEntriesKeyRef.current = entriesKey;
	}, [entriesKey]);
	useEffect(() => {
		return () => {
			const key = lastEntriesKeyRef.current;
			if (key === null) return;
			const state = useDishMediaEntriesStore.getState();
			const dirty = Object.entries(initialSavedRef.current).some(([id, wasSaved]) => {
				const entry = state.entriesByMediaId[id];
				return entry !== undefined && Boolean(entry.dish_media.isSaved) !== wasSaved;
			});
			// ⚠️ base（一覧・Map 共有）の queryKey は **絶対に invalidate しない**。
			// あれは 964MB の `dish_reviews` に対する走査になる（#1395 §0(A)）。
			// 消すのは店舗スコープの Sheet スライス 1 本だけで、これは nested loop に落ちて安い
			if (dirty && sheetQueryKeyRef.current !== null) {
				useMyDishesStore.getState().clearQuery(sheetQueryKeyRef.current);
			}
			state.clearByKey(key);
			initialSavedRef.current = {};
		};
	}, []);

	const deletedIds = useDishMediaEntriesStore((state) => state.deletedIds);

	/*
	#1752 合成ページ（写真の無い記録）の差し込み。`DishMediaFeed` へオプトインで渡す。

	⚠️ `order` / `render` は memo 化して渡すこと（`DishMediaFeed` の `customPages` の JSDoc）。
	   毎レンダー新しい関数を渡すと、並びの再計算が全レンダーで走る。
	*/
	const reviewPageIdSet = useMemo(() => new Set(reviewPageIds), [reviewPageIds]);
	const orderPageIds = useCallback(
		(storeIds: string[]) => {
			const live = new Set(storeIds);
			// 記録の並び（写真あり・なし混在）のうち、実際に手元にあるものだけを残す
			const merged = orderedPageIds.filter((id) => live.has(id) || reviewPageIdSet.has(id));
			// M-2 で «ページ外の 1 件» を先頭へ積んだときのように、行に無い id がストアに居ることがある。
			// 落とすと開こうとした料理が消えるので、従来どおり先頭へ残す
			const mergedSet = new Set(merged);
			const extras = storeIds.filter((id) => !mergedSet.has(id));
			return [...extras, ...merged];
		},
		[orderedPageIds, reviewPageIdSet],
	);
	const renderReviewPage = useCallback(
		(id: string) => {
			const item = reviewOnlyItemByKey.get(id);
			if (item === undefined) return null;
			// 出口（閉じる / お店の詳細）はページ側が自分で持つ（`MyDishOwnReviewPage`）
			return <MyDishOwnReviewPage item={item} />;
		},
		[reviewOnlyItemByKey],
	);
	const customPages = useMemo(
		() =>
			reviewPageIds.length === 0 ? undefined : { ids: reviewPageIds, order: orderPageIds, render: renderReviewPage },
		[orderPageIds, renderReviewPage, reviewPageIds],
	);

	/** このページが実際に並べる順（合成ページ込み）。位置バーと index はこれに対して引く */
	const pageIds = useMemo(() => (customPages ? orderPageIds(feedIds) : feedIds), [customPages, feedIds, orderPageIds]);
	/*
	#1629【35/40】**«残っている件数» は削除済みを引いてから数える。**

	オーナー実機で「削除したら次の投稿が無限ローディングになった」が 3 巡続いた。
	実ログ（2026-08-29）で確定した筋道はこうである。

	  1. グリッドから開いたフィードは `item` スコープ ＝ **1 ページに 1 レコード**しかない
	     （実ログの `GET /v1/dish-media?ids=` が毎回 1 件なのが証拠）
	  2. その 1 件を削除すると `deletedIds` に墓標が立つ。`DishMediaFeed` は墓標を除いた
	     結果が空になるので **`null` を返す**（黒いまま）
	  3. ところが親のここは **ストアの `feedIds`（墓標を含んだまま）** で数えていたので
	     `feedIds.length > 0` ＝ «中身がある» と判断し、ローディングでも 0 件でもない
	     «何も出ない» 状態で固定されていた
	  4. さらに取得の effect は `mediaIds.length === 0` で早期 return するため、
	     **二度と取り直しも起きない**

	墓標を引いた `liveFeedCount` で数えれば、この状態は正しく «0 件» に落ちる。
	⚠️ `feedIds` そのものは `DishMediaFeed` へ渡さない（あちらが自前で墓標を見る）。
	   ここで変えるのは **数え方だけ** である。

	#1752 合成ページ（写真の無い記録）はメディアではないので墓標が立たない。
	`livePageIds` は «この画面が実際に並べるページ» で、`liveFeedCount` は
	«そのうちメディアのページ» である。**待つかどうかはメディアの側で決める**（下の showLoading）。
	*/
	const livePageIds = useMemo(() => pageIds.filter((id) => !deletedIds[id]), [pageIds, deletedIds]);
	const liveFeedCount = useMemo(() => feedIds.filter((id) => !deletedIds[id]).length, [feedIds, deletedIds]);
	const livePageCount = livePageIds.length;
	const isEmptiedByBlock = useDishMediaEntriesStore(selectIsEmptiedByBlock(entriesKey ?? ""));
	const isAllBlocked = isActive && scope.kind !== "item" && livePageCount === 0 && isEmptiedByBlock;
	useEffect(() => {
		if (isAllBlocked) onAllBlocked?.();
	}, [isAllBlocked, onAllBlocked]);

	/** R1: index は «Feed が実際に並べている ids» に対して引く。見つからなければ先頭 */
	const initialIndex = useMemo(() => {
		// #1752 «開くべき記録» はメディアとは限らない。`itemKey` しか無い（= 写真の無い記録を
		// 直接開いた）ときは合成ページの位置を返す
		const target = targetMediaId ?? (itemKey !== null && reviewPageIdSet.has(itemKey) ? itemKey : null);
		if (target === null) return 0;
		const index = livePageIds.indexOf(target);
		return index >= 0 ? index : 0;
	}, [itemKey, livePageIds, reviewPageIdSet, targetMediaId]);

	/**
	 * #1397 (PR5/5) chips が読む「いま見ているエントリ」。
	 *
	 * `DishMediaFeed` の既存 prop `onIndexChange` で index だけを受け取り、`feedIds` を引いて
	 * `dish_media.id` へ変換する（先例: `features/map/components/FeedDishMediaViewer.tsx` の
	 * 「現在の index からエントリを snapshot 読みする」形）。**`DishMediaFeed` は 1 行も変えない**。
	 *
	 * ⚠️ 初期値を `0` にしないこと。`onIndexChange` は viewability が **変化したとき**にしか
	 * 発火しないので（`DishMediaFeed.tsx` の `v.index === prev` ガード）、`initialIndex` の位置で
	 * 開いてそのまま何もスワイプしなかった場合は 1 度も呼ばれない。`null` を初期値にして
	 * 「まだ通知が来ていない間は `initialIndex` を見る」形にすると、開いた瞬間から
	 * **実際に見ている料理**の chip が出る。
	 *
	 * ⚠️ `DishMediaFeed` は最初に届いた非空の ids を内部 state に固定する。ここで引いている
	 * `feedIds` はストアの生値だが、ハイドレーション後にこのキーの ids を書き換える経路は
	 * unmount 時の `clearByKey` しか無いので、両者は同じ並びのままである。
	 */
	const [viewedIndex, setViewedIndex] = useState<number | null>(null);
	const currentIndex = viewedIndex ?? initialIndex;
	/*
	#1752 いま見ているページ。合成ページ（写真の無い記録）を見ている間は «エントリ» が無いので
	`currentEntry` は null になり、chips は出さない（本文の上に重ねない）。
	*/
	const currentPageId =
		livePageIds.length > 0 ? (livePageIds[Math.min(currentIndex, livePageIds.length - 1)] ?? null) : null;
	const isViewingReviewPage = currentPageId !== null && reviewPageIdSet.has(currentPageId);
	const currentMediaId = isViewingReviewPage ? null : currentPageId;
	const currentEntry = useDishMediaEntriesStore(selectEntryByMediaId(currentMediaId ?? ""));

	// m-1: 失敗と 0 件を区別し、失敗のほうにだけ再試行を出す。どちらの取得が失敗したかで
	// 叩き直す先を変える（行の取得なら `refreshRows`、メディアの取得なら該当キーの
	// エラー状態を消して effect の `!error` ガードを解く）
	const handleRetry = useCallback(() => {
		if (rowsError !== null) {
			refreshRows();
			return;
		}
		if (entriesKey !== null) {
			useDishMediaEntriesStore.getState().clearByKey(entriesKey);
			requestedKeyRef.current = null;
			setSettledKey(null);
			setRetryNonce((n) => n + 1);
		}
	}, [entriesKey, refreshRows, rowsError]);

	// ⚠️ ローディングは «まだ結果が出ていない» ときだけに絞ること。失敗しても止まる形にしないと
	// スピナーで固着する（`restaurant/[restaurantId]/feed.tsx` と同じ判断）。
	// #1375 実機確認（3 巡目）: `isActive` を条件に入れない。まだ前面に来ていない
	// （= 取得を始めていない）隣のページを «0 件 = 見つかりません» と誤表示すると、
	// 縦フリックの途中に「見つかりません」が挟まって壊れて見える。
	// 未取得はエラーでも 0 件でもなく «読み込み中» である
	const isFetchingRows = !hasFetchedRows && rowsError === null;
	const isHydratingMedia = mediaIds.length > 0 && settledKey !== hydrationKey && mediaError === null;

	/*
	#1752 **ページの «有無» と «待つかどうか» を分ける。**

	- 待つ（スピナー）かどうかは **メディアの側**で決める。`DishMediaFeed` は最初に届いた
	  非空の並びを固定するので、メディアが届く前に «合成ページ 1 件» で描き始めると
	  **後から来たメディアのページが永久に並ばない**（写真ありの記録が消えて見える）
	- 0 件かどうかは **合成ページを足してから**数える。ここを liveFeedCount のままにすると、
	  写真の無い記録しか無い日（オーナー報告の 8/20）が «0 件 = 見つかりません» に落ちる
	*/
	const showLoading = liveFeedCount === 0 && (isFetchingRows || isHydratingMedia);
	const hasError = rowsError !== null || mediaError !== null;
	// 「行は読めたが 1 ページも作れない」は再試行の口を出さない 0 件表示
	const showEmpty = !showLoading && livePageCount === 0 && !hasError;
	// m-1: 失敗はこちらだけ。「見つかりません」の 1 行で終わらせず再試行を出す
	const showError = !showLoading && livePageCount === 0 && hasError;

	return (
		<View style={styles.container} testID={`my-dishes-feed-page-${feedScopeId(scope)}`}>
			{entriesKey !== null && livePageCount > 0 && !showLoading ? (
				<>
					{/* ⚠️ `initialIndex` は «ids が確定してから» 渡す。DishMediaFeed は最初に届いた
					    非空の ids で並びを固定するので、ここで描き始める時点の index が最終値になる。
					    #1375 実機確認（5 巡目）: **どちらのスコープも横** = そのスコープの中の別の投稿。
					    縦は外側のページャ（前後の «記録がある日» / 前後の店舗）が受け持つ。
					    2 巡目では date だけ横にしていたが、入口によって指の向きが変わるのが
					    分かりにくいという指摘を受けて揃えた。

					    #1629 【設計】`item` スコープ（グリッド由来）でも `horizontal` は付けたままにする。
					    ids が必ず 1 件なので **横に送れる先はもともと無く**、オーナー指摘の
					    «グリッドは上下だけ» は満たされる。外すと縦の FlatList が縦のページャの中に
					    入れ子になり、Android の nested scroll でページ送りのパンを内側が食う恐れがある。
					    «横を消す» のは軸の指定ではなく **1 ページ 1 件にすること**で達成している */}
					{/*
					#1641【オーナー実機報告 2026-08-31】⚠️ **`isScreenActive` を外さないこと。**

					報告は 3 件とも «押したカードの次の音が鳴る» だった。

					    ホンデポチャ（3番目）を押す → 4番目（Instagram）の音が鳴る
					    麦と麺助（4番目 / Instagram）を押す → 5番目（YouTube）の音が鳴る
					    YouTube から上へスクロール → YouTube の音が鳴り続ける

					真因はこのページの **描画の門（上の `entriesKey !== null && liveFeedCount > 0`）が
					`isActive` を見ていない**ことだった。#1629【18】の先読みは
					`shouldPrefetch={index === activeScopeIndex + 1}` で **隣のページの取得を開ける**。
					取得が通ると `entriesKey` が非 null になり、門を抜けて `DishMediaFeed` が描かれる。
					グリッド由来のページは **ids が必ず 1 件**なので、その中では常に
					`index(0) === currentIndex(0)` ＝ **マウントした瞬間に前面扱いで鳴り出す**。

					⚠️ 門そのものを `isActive` で閉じると **先読みの意味が無くなる**（描画まで遅れる）。
					   ここは «描くが鳴らさない» が正解なので、前面かどうかだけを下へ伝える。
					⚠️ `screenFocused`（ルート単位）では分けられない。同じルートの中の別ページだから。
					*/}
					<DishMediaFeed
						entriesKey={entriesKey}
						idType="dish_media"
						initialIndex={initialIndex}
						onIndexChange={setViewedIndex}
						horizontal
						isScreenActive={isActive}
						/* #1752 写真の無い記録（クチコミだけの記録）を、この並びの中のページとして描く */
						customPages={customPages}
					/>
					{/* #1375 実機確認（2 巡目）: «何個目を見ているか» をストーリーズと同じ
					    セグメントバーで出す。件数が多いとバーが細くなりすぎるので数字も添える。
					    5 巡目で横スクロールが両スコープになったので、バーも両方で出す */}
					{livePageIds.length > 1 && (
						<View
							style={{ ...styles.positionContainer, top: Platform.OS === "ios" ? 48 : 8 }}
							pointerEvents="none"
							testID="my-dishes-feed-position">
							<View style={styles.positionBars}>
								{/* #1752 バーは «記録の数» で引く。メディアの数（feedIds）で引くと、
								    写真の無い記録が混ざった瞬間に «3 件のうち 2 件» しか出ない */}
								{livePageIds.map((id, index) => (
									<View key={id} style={[styles.positionBar, index === currentIndex && styles.positionBarActive]} />
								))}
							</View>
							<Text style={styles.positionCounter} testID="my-dishes-feed-position-counter">
								{`${Math.min(currentIndex + 1, livePageIds.length)} / ${livePageIds.length}`}
							</Text>
						</View>
					)}
					{/* #1397 (PR5/5) contextual filter chips。**`DishMediaFeed` の外側**に重ねるので、
					    店舗フィード・通知フィード・投稿フィードの振る舞いは一切変わらない（§10-1） */}
					{/*
					#1629【オーナー実機報告】**chips を上部へ戻す。**

					> フィードの「ラーメンで絞る」などがクチコミ上に重なって自分の書いたレビューが見えない

					#1375 3 巡目では «上部は日付インジケータと閉じるが居る» という理由で下部へ置いた。
					しかし下部は **クチコミ（`DishReviewsSection`）の場所**である。あちらは
					`position: absolute / bottom: 0 / maxHeight: 200` で下端 200pt までを使うので、
					`bottom: 12` に置いた chips は必ずその上に重なる。**読ませたい本文の方が優先**なので、
					chips は上のインジケータの下へ移す（そこはメディアが見えているだけの余白）。

					⚠️ 下へ戻すなら、`DishReviewsSection` の下端を chips のぶん持ち上げる必要がある。
					   位置だけ動かすと、また本文の上に重なる。
					*/}
					{/* #1752 クチコミのページでは chips を出さない。あれは «いま見ている料理で絞る»
					    ための道具で、絞る相手（エントリ）が無い。#1629 の「クチコミの上に重なって
					    自分のレビューが見えない」を、こちらのページで作り直さないためでもある */}
					{isViewingReviewPage ? null : (
						<View
							style={{ ...styles.chipsContainer, top: Platform.OS === "ios" ? 48 + 28 : 8 + 28 }}
							pointerEvents="box-none">
							<MyDishesFeedChips entry={currentEntry} />
						</View>
					)}
				</>
			) : showLoading ? (
				<View style={styles.centered} testID="my-dishes-feed-loading">
					<LoadingIndicator size="large" />
				</View>
			) : showError ? (
				<View style={styles.centered} testID="my-dishes-feed-error">
					<Text style={styles.emptyText}>{i18n.t("Common.errors.unexpected")}</Text>
					<TouchableOpacity
						testID="my-dishes-feed-retry"
						style={styles.retryButton}
						onPress={handleRetry}
						accessibilityRole="button"
						accessibilityLabel={i18n.t("Common.retry")}>
						<Text style={styles.retryText}>{i18n.t("Common.retry")}</Text>
					</TouchableOpacity>
				</View>
			) : showEmpty ? (
				<View style={styles.centered} testID="my-dishes-feed-empty">
					<Text style={styles.emptyText}>{i18n.t("Common.errors.notFound")}</Text>
				</View>
			) : null}
		</View>
	);
});

const createStyles = (c: Palette) =>
	StyleSheet.create({
		container: {
			flex: 1,
			backgroundColor: FixedColors.badgeBackground,
		},
		centered: {
			flex: 1,
			justifyContent: "center",
			alignItems: "center",
			padding: 16,
		},
		emptyText: {
			fontSize: 16,
			color: FixedColors.onMedia,
			textAlign: "center",
		},
		retryButton: {
			marginTop: 16,
			paddingHorizontal: 20,
			paddingVertical: 10,
			borderRadius: 20,
			// #1375（5 巡目・デザインレビュー #3）パレットに無い青をやめる
			backgroundColor: FixedColors.onMedia,
		},
		retryText: {
			fontSize: 14,
			fontWeight: "600",
			// 地が白になったので文字は黒
			color: c.textPrimaryAlt,
		},
		// chips の帯。閉じるボタン（zIndex: 10）と同じ高さに置き、重ならないよう
		// chips 側で右に余白を取っている（MyDishesFeedChips.tsx の `container`）
		chipsContainer: {
			position: "absolute",
			left: 0,
			right: 0,
			zIndex: 9,
		},
		// «その日の n 件目» のインジケータ。閉じるボタン（右上）と重ならないよう右へ余白を取る
		positionContainer: {
			position: "absolute",
			left: 16,
			right: 64,
			zIndex: 9,
			gap: 4,
		},
		positionBars: {
			flexDirection: "row",
			gap: 3,
		},
		positionBar: {
			flex: 1,
			height: 2,
			borderRadius: 1,
			backgroundColor: "rgba(255,255,255,0.35)",
		},
		positionBarActive: {
			backgroundColor: FixedColors.onMedia,
		},
		positionCounter: {
			fontSize: 11,
			fontWeight: "700",
			color: "rgba(255,255,255,0.9)",
		},
	});
