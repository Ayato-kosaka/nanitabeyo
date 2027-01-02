import {
	DEFAULT_TIMEOUT,
	by,
	device,
	element,
	existsNow,
	tapWhenVisible,
	visibleNow,
	waitFor,
	waitUntil,
	waitUntilGone,
	waitUntilNotVisible,
	waitUntilVisible,
} from "../fixtures/e2e";

/**
 * 🍽️ 「食べたい/食べた」タブの Screen Object（e2e-web の pages/MyDishesPage.ts に対応）
 * （#1396 でレビュータブから差し替え）
 *
 * 対応画面:
 * - `app-expo/app/[locale]/(tabs)/my-dishes/index.tsx`（タブ本体。ログイン状態で表示が分岐する）
 * - `app-expo/app/[locale]/(tabs)/my-dishes/filters.tsx`（3 ビュー共有フィルタの編集画面。#1403 で追加）
 * - `app-expo/app/[locale]/restaurant/[restaurantId]/review.tsx`
 *   （`features/map/components/ReviewForm.tsx`。レビュー投稿フォーム本体。#1396 でも中身は不変）
 *
 * 表示内容はログイン状態で分岐する（index.tsx）:
 * - 匿名ユーザー: ゲスト向け説明 + ログイン CTA（`MyDishes.guest.*`）
 * - ログイン済み: 3 ビュー（Map/リスト/Calendar）+ 共有フィルタ + 記録 CTA（`MyDishes.record.cta`）→ SelectRestaurantScreen へ
 *
 * ## このクラスがカバーする範囲
 * ゲスト向け表示と記録 CTA（旧 `postButton`）に加え、認証済み専用のレビュー投稿フォーム
 * （comment/dishCategory/price/star/submit）の定義も引き続き持つ
 * （`features/map/components/ReviewForm.tsx` 由来で #1396 では変更していない）。
 * #1403 (PR1) で **3 ビューの切替**（`selectView` / `expectOnlyViewVisible`）と
 * **3 ビュー共有フィルタ**（`applyStatusFilter` / `isFilterStatusSelected`）を足した。
 *
 * ## 写真付きレビュー投稿の扱い（#1031 B6 → #1027 で解決）
 * フォトピッカーは OS のアプリ外プロセスで動作するため Detox からは操作できない。
 * 現在は E2E ビルドに限りメディア選択を固定画像へ差し替えるフックを app-expo 側へ用意しており
 *（`app-expo/lib/e2e/selectMediaStub.ts`）、投稿フォームの操作メソッドは実際に
 * tests/mutation/review-post.test.ts から使われている。
 * **`EXPO_PUBLIC_E2E_MEDIA_HOOK=1` を立ててビルドしていないとフォームが開かない**点に注意。
 */
export class MyDishesScreen {
	/**
	 * レビュー投稿フォーム関連の待機に使うタイムアウト (ms)。
	 * 店舗レコードの作成・メディアのアップロード・レビュー登録がいずれもバックエンド往復を伴うため、
	 * 画面表示待ちの既定値（DEFAULT_TIMEOUT）では足りない。
	 */
	static readonly FORM_TIMEOUT = 90_000;

	// ── ゲスト向け表示 ──────────────────────────────────────────────────
	/** ゲスト向け説明文（testID: my-dishes-guest-description） */
	readonly guestDescription = by.id("my-dishes-guest-description");
	/** ゲスト向けログイン CTA（testID: my-dishes-guest-login-button） */
	readonly guestLoginButton = by.id("my-dishes-guest-login-button");

	// ── ログイン済み向け表示 ────────────────────────────────────────────
	/**
	 * 記録 CTA（testID: my-dishes-record-button）。
	 *
	 * #1375 実機確認: 押下先は **«追加» のシート**（`add-record`。SNS 取り込み / 食べたを記録の 2 タブ）になった。
	 * SelectRestaurantScreen へはその上部タブ「食べた」（`sns-import-tab-eaten`）から入る。
	 * また **ゲストにも表示される**（取り込みはログイン不要のため）。
	 * 以前の「ログイン済みのみ表示 / 押すと店舗選択」を前提にした検証を書かないこと。
	 */
	readonly recordButton = by.id("my-dishes-record-button");
	/** SNS 取り込み画面の上部タブ「食べた」。ここから従来のレビュー投稿導線へ入る */
	readonly snsImportEatenTab = by.id("sns-import-tab-eaten");
	/** 統合フォームの「お店を選ぶ」（pick モードの地図を開く） */
	readonly eatenPickRestaurantButton = by.id("sns-import-eaten-pick-restaurant");

	// ── #1375 Map のピン → 全画面 Feed / 下部の常設シート（定義のみ） ──────────────
	/**
	 * ⚠️ **ここから下は定義のみで、まだ spec から使っていない。**
	 *
	 * Detox には Playwright の `page.route()` に相当する «API を差し替える» 仕組みが無く、
	 * この導線はテストアカウントの実データ（どの店に何件の記録があるか）に丸ごと依存する。
	 * 実データは変動するので、Detox 側で「ピンをタップして Sheet を開く」を書くと
	 * **落ちるときに «実装が壊れた» のか «データが変わった» のか区別できない**テストになる。
	 * e2e-mobile の my-dishes がゲスト向けだけに留まっているのと同じ理由である
	 * （`tests/my-dishes/my-dishes-guest.test.ts` のスコープ）。
	 *
	 * web 側の証跡は `e2e-web/tests/authenticated/my-dishes-sheet-feed.spec.ts` が持つ。
	 * native で固定するときは、記録を作る `@mutation` 相当のセットアップとセットで書くこと。
	 *
	 * #1375 実機確認: **ピンタップは Sheet を開かず Feed へ push する**ようになった。
	 * 下部のシートは «常設»（ピン選択に依存しない）へ役割が変わっている。
	 */
	/** Map の店舗ピン（`MyDishesMapView.tsx`。同一店舗につき 1 つ） */
	readonly mapPin = by.id("my-dishes-map-pin");
	/** Map の「このエリアで再検索」。Map が見えている間だけ、利用者に見える */
	readonly mapSearchThisArea = by.id("my-dishes-search-this-area");
	/** Map 下部の常設シート（`MyDishesMapSheet.tsx`）。ピンを押さなくても出ている */
	readonly mapSheet = by.id("my-dishes-map-sheet");
	/** 常設シートのタイル。動的 testID は作らないので `atIndex()` で指す（#1396 §6-1） */
	readonly mapSheetTile = by.id("my-dishes-map-sheet-tile");
	/** 全画面 Feed（`app/[locale]/(tabs)/my-dishes/feed.tsx`） */
	readonly feedScreen = by.id("my-dishes-feed-screen");
	/** 全画面 Feed の閉じるボタン */
	readonly feedCloseButton = by.id("my-dishes-feed-close-button");
	/** contextual filter chips の帯（#1397 PR5） */
	readonly feedChipsBar = by.id("my-dishes-feed-chips");
	/** chip 1 つ 1 つ。`atIndex()` で指す（同上） */
	readonly feedChip = by.id("my-dishes-feed-chip");

	// ── レビュー投稿フォーム（#1031 B6: 定義のみ。`ReviewForm.tsx` 由来、認証済み専用） ──────
	/** レビュー本文入力欄（`ReviewForm.tsx:578`） */
	readonly commentInput = by.id("review-comment-input");
	/** 料理カテゴリ選択行（`ReviewForm.tsx:596`）。タップで dishCategorySearch モーダルが開く */
	readonly dishCategoryRow = by.id("review-dish-category-row");
	/** 料理カテゴリ検索モーダル本体（`ReviewForm.tsx:722`, `DishCategorySearchForm`） */
	readonly dishCategorySearch = by.id("dish-category-search");
	/** 価格入力欄（`ReviewForm.tsx:635,646`） */
	readonly priceInput = by.id("review-price-input");
	/** 投稿ボタン（`ReviewForm.tsx:706`） */
	readonly submitButton = by.id("review-submit-button");
	/**
	 * 投稿ボタン内のローディングスピナー（#1136）。
	 *
	 * `PrimaryButton` は `testID` を渡されたとき、内側の `LoadingIndicator` へ `${testID}-loading` を
	 * 派生させる（app-expo/components/PrimaryButton.tsx）。**`loading` が false の間は
	 * そもそもレンダリングされない**ため、この要素の有無がそのまま `isSubmitting` の観測点になる。
	 * e2e-web が `role="status"` で見ているものと同じ実体を指す。
	 */
	readonly submitLoadingIndicator = by.id("review-submit-button-loading");

	/**
	 * 星評価ボタン（`ReviewForm.tsx:671`）。1〜5 の整数を渡す。
	 * @param star 1〜5
	 */
	star(star: 1 | 2 | 3 | 4 | 5) {
		return by.id(`review-star-${star}`);
	}

	/** ゲスト向けログイン CTA が表示されるまで待つ */
	async expectGuestViewLoaded(timeout: number = DEFAULT_TIMEOUT): Promise<void> {
		await waitUntilVisible(this.guestLoginButton, timeout);
	}

	/** ゲスト向けログイン CTA をタップする */
	async tapGuestLogin(): Promise<void> {
		await tapWhenVisible(this.guestLoginButton);
	}

	// ── ログイン済み / レビュー投稿フォームの操作（#1031 B6 の再開後に追加） ──────────────

	/** 料理カテゴリ検索モーダルの入力欄（`ReviewForm.tsx` が testID="dish-category-search" を渡している） */
	readonly dishCategoryInput = by.id("dish-category-search-input");

	/** 料理カテゴリ検索モーダルの候補（0 始まり） */
	dishCategorySuggestion(index: number): Detox.NativeMatcher {
		return by.id(`dish-category-search-suggestion-${index}`);
	}

	/**
	 * ＋（記録 CTA）を押して «追加» のシート（`add-record`。SNS 取り込み / 食べたを記録）を開く。
	 *
	 * #1629 `gotoRecordDish()` がここから «食べた» タブまで一気に進むため、
	 * **シートを開いただけの状態**を見たいテスト（SNS 取り込み側）から使えるよう切り出した。
	 */
	async openRecordSheet(timeout: number = DEFAULT_TIMEOUT): Promise<void> {
		await waitUntilVisible(this.recordButton, timeout);
		await tapWhenVisible(this.recordButton);
		await waitUntilVisible(this.snsImportEatenTab, timeout);
	}

	/** «追加» のシートの上部タブ «食べた» へ切り替える（シートが開いている前提） */
	async openEatenTab(timeout: number = DEFAULT_TIMEOUT): Promise<void> {
		await waitUntilVisible(this.snsImportEatenTab, timeout);
		await tapWhenVisible(this.snsImportEatenTab);
	}

	/**
	 * 記録 CTA から「お店選択」画面へ進む。
	 *
	 * #1375 実機確認: ＋ の押下先は **SNS URL 取り込み画面**になったので、
	 * 「お店選択」（＝レビュー投稿の入口）へはその上部タブ「食べた」を経由する。
	 * 呼び出し側が毎回 2 タップ書くと導線変更のたびに全 spec を直すことになるので、
	 * ここに 1 本だけ置く。
	 */
	async gotoRecordDish(timeout: number = DEFAULT_TIMEOUT): Promise<void> {
		await this.openRecordSheet(timeout);
		await this.openEatenTab(timeout);
		// #1375（3 巡目）「食べた」タブは統合フォームになった。お店はフォーム先頭の
		// 「お店を選ぶ」から pick モードの地図（select-restaurant）で選ぶ
		await waitUntilVisible(this.eatenPickRestaurantButton, timeout);
		await tapWhenVisible(this.eatenPickRestaurantButton);
	}

	/**
	 * レビュー投稿フォームが操作可能になるまで待つ。
	 *
	 * #1031 B6 フォームは入場直後のメディア選択が完了するまで本文入力欄を描画しない。
	 * E2E ビルドではメディア選択が固定画像へ差し替わる（app-expo の lib/e2e/selectMediaStub.ts）ため、
	 * ここで待てるのはその差し替えが効いている場合だけ。**待てない場合はフックが無効なビルド**を疑うこと。
	 */
	async expectFormLoaded(timeout: number = DEFAULT_TIMEOUT): Promise<void> {
		await waitUntilVisible(this.commentInput, timeout);
	}

	/**
	 * レビュー本文を入力する。
	 * #1031 Android の Detox は ASCII 以外を `typeText` できないため `replaceText` を使う。
	 */
	async fillComment(text: string): Promise<void> {
		await tapWhenVisible(this.commentInput);
		await element(this.commentInput).replaceText(text);
	}

	/** 料理カテゴリを検索して先頭候補を選ぶ（`isValid` に dishCategoryId が必須のため省略できない） */
	async chooseDishCategory(query: string, timeout: number = DEFAULT_TIMEOUT): Promise<void> {
		await tapWhenVisible(this.dishCategoryRow);
		await waitUntilVisible(this.dishCategoryInput, timeout);
		await element(this.dishCategoryInput).replaceText(query);
		await waitUntilVisible(this.dishCategorySuggestion(0), timeout);
		await tapWhenVisible(this.dishCategorySuggestion(0));
	}

	/**
	 * #1375（6 巡目）記録フローの **1 歩目 = 料理カテゴリー**。
	 *
	 * オーナー指示で「お店 → 料理 → 写真 → …」の順になり、カテゴリーが決まるまで
	 * 写真もコメント欄も出なくなった。上の `chooseDishCategory`（フォーム内の行から
	 * 別画面を開く経路）とは **別物**で、こちらは店を選んだ直後に必ず通る。
	 *
	 * その店に既存の料理があれば一覧の先頭を、無ければ打った名前で新規に作る。
	 */
	readonly dishCategoryStepInput = by.id("review-dish-category-step-search-input");

	/**
	 * #1629 この欄は **プロジェクト標準のオートコンプリート**（`DishCategoryAutocomplete`）になった。
	 *
	 * «この名前で決める» は無くなった（押せるのに必ず失敗するボタンだったため）。選ぶ道は 2 つ:
	 *
	 * 1. 打って出たマスタの候補（`-search-suggestion-0`）
	 * 2. 未入力のときに出る «この店の料理»（`-item-0`）
	 *
	 * ⚠️ どちらも **並び順**の testID で指す。カテゴリ id では指せない（`by.id` に前方一致が無い）。
	 */
	readonly dishCategoryStepSuggestion = by.id("review-dish-category-step-search-suggestion-0");
	readonly dishCategoryStepFirstItem = by.id("review-dish-category-step-item-0");

	/** #1671 «お店の情報を確認» ページ（記録フローに後から挿さった一歩） */
	readonly confirmRestaurantSubmit = by.id("confirm-restaurant-submit");

	/**
	 * #1579 【バグ】#1671 が記録フローへ «お店の情報を確認» を挿したのに、e2e が追随していなかった。
	 *
	 * `select-restaurant.tsx` は選ばれた店が **新規、または住所が空の既存店**なら
	 * 確認ページへ push する（Google の値をそのまま自社データにしないため）。
	 * したがって **出るかどうかはその時の dev データ次第**で、固定の手順にはできない。
	 *
	 * 09-09 夜間の `review-price-keyboard` はここで止まっており、失敗のコマは
	 * 「お店の情報を確認」（スターバックス コーヒー 渋谷cocoti店）だった。
	 * 料理カテゴリの手前で 90 秒待って落ちていたので «カテゴリ選択が壊れている» ように見えるが、
	 * **そこへ到達していなかった**だけである。
	 *
	 * #2350 どちらの画面かは、器ではなく操作する部品（検索の入力欄・確定のボタン）で見分ける。
	 * 器の可視は、iOS では当てにならない（`visibleParts` を参照）
	 *
	 * ⚠️ 同じ導線を通る `review-submit-loading` / `review-post` は @mutation なので夜間では
	 *    走らない。**«夜間が緑» は «その導線が通る» の根拠にならない。**
	 *    だからこの処理は spec 側ではなくここへ置いてある（3 本が黙ってずれる形にしない）。
	 */
	private async confirmRestaurantIfAsked(timeout: number): Promise<void> {
		await waitUntil(
			async () => {
				// 料理カテゴリまで来ていれば確認ページは出なかった（既存店だった）
				if (await visibleNow(this.dishCategoryStepInput, 1_000)) return true;
				if (await visibleNow(this.confirmRestaurantSubmit, 1_000)) {
					await tapWhenVisible(this.confirmRestaurantSubmit, timeout);
					return true;
				}
				return false;
			},
			{ timeout, description: "料理カテゴリの選択、または #1671 «お店の情報を確認» ページ" },
		);
	}

	async chooseDishCategoryInRecordFlow(query: string, timeout: number = DEFAULT_TIMEOUT): Promise<void> {
		await this.confirmRestaurantIfAsked(timeout);
		await waitUntilVisible(this.dishCategoryStepInput, timeout);
		/*
		⚠️ #1629 **打つ前に必ずタップして «フォーカスさせる»。**

		`DishCategoryAutocomplete` は候補リストを `showSuggestions = 文字数 >= 2 && isFocused`
		で出す。Detox の `replaceText` は文字を入れるだけでフォーカスを伴わないため、
		いきなり打つと **候補が 1 度も描画されない**。API は 6 件返しているのに
		`-search-suggestion-0` が現れず 8 秒待って落ちる、という形になる
		（実測: run 33321841744。BigQuery 側には `dish_category_search_success {resultCount: 6}` が残っていた）。

		人も «タップしてから打つ» ので、この順にするのが実際の操作にも忠実である。
		*/
		await tapWhenVisible(this.dishCategoryStepInput, timeout);
		await element(this.dishCategoryStepInput).replaceText(query);
		// 打ったらマスタの候補が出る。出なければ «この店の料理» の先頭を押す
		try {
			await waitUntilVisible(this.dishCategoryStepSuggestion, 8000);
			await tapWhenVisible(this.dishCategoryStepSuggestion);
		} catch {
			await element(this.dishCategoryStepInput).replaceText("");
			await tapWhenVisible(this.dishCategoryStepFirstItem, 8000);
		}
		// 決まると 2 歩目（写真を選ぶ）が出る。コメント欄はまだ出ない
		await waitUntilVisible(this.addPhotoPlaceholder, timeout);
	}

	/** 写真を選ぶ 1 歩（#1375 オーナー指示 7 巡目） */
	readonly addPhotoPlaceholder = by.id("review-add-photo-placeholder");
	readonly pickFromLibraryButton = by.id("review-pick-from-library");
	readonly skipPhotoButton = by.id("review-skip-photo");

	/**
	 * 写真の選択を済ませてフォームへ進む。
	 *
	 * 既定は «ライブラリから選ぶ»。E2E ビルドではメディア選択が固定画像へ差し替わるので
	 * OS のピッカーは開かない（`app-expo/lib/e2e/selectMediaStub.ts`）。
	 * `skip: true` を渡すと «写真なし» で進む。
	 */
	async chooseMediaInRecordFlow(options: { skip?: boolean } = {}, timeout: number = DEFAULT_TIMEOUT): Promise<void> {
		await waitUntilVisible(this.addPhotoPlaceholder, timeout);
		await tapWhenVisible(options.skip ? this.skipPhotoButton : this.pickFromLibraryButton, timeout);
		// 決めるとフォーム（コメント欄）が出る
		await waitUntilVisible(this.commentInput, timeout);
	}

	/**
	 * 価格欄が画面に入るまで、フォームを送る。
	 *
	 * #2350 iPhone の画面では、写真とコメント欄の下にある価格欄が、投稿ボタンの帯より下に隠れている（run 53251533506）。
	 * 利用者もフォームを送ってから押す。フォームのスクロールには testID が無いため、iOS では «価格欄を含むスクロール»
	 * （`RCTEnhancedScrollView`）で掴む。Android の CI の画面では、送らなくても見えている
	 */
	async scrollToPrice(): Promise<void> {
		if (device.getPlatform() !== "ios") return;
		const form = by.type("RCTEnhancedScrollView").withDescendant(this.priceInput);
		await waitFor(element(this.priceInput)).toBeVisible().whileElement(form).scroll(150, "down", 0.5, 0.5);
	}

	/** 価格を入力する（数値のみ。`isValid` は 0 より大きい有限数を要求する） */
	async fillPrice(price: string): Promise<void> {
		await element(this.priceInput).atIndex(0).replaceText(price);
	}

	/** 星評価を選ぶ */
	async rate(star: 1 | 2 | 3 | 4 | 5): Promise<void> {
		await tapWhenVisible(this.star(star));
	}

	/** 投稿ボタンをタップする */
	async submit(): Promise<void> {
		await tapWhenVisible(this.submitButton);
	}

	/**
	 * 投稿ボタンにスピナーが出ている（= `isSubmitting` が true）かを **待たずに** 判定する（#1136）。
	 * 「出るまで待つ」側は `waitUntil` と組み合わせて spec 側で行う。
	 */
	async isSubmitting(): Promise<boolean> {
		return existsNow(this.submitLoadingIndicator, 1_000);
	}

	/**
	 * 投稿ボタンが押下可能かを `getAttributes()` で読み取る（#1136）。
	 *
	 * Detox には `accessibilityState` を直接検証するマッチャが無い（utils/waits.ts の `waitUntil` 参照）。
	 * `PrimaryButton` は `disabled={isDisabled}` を `Pressable` へ渡しており、React Native は
	 * これを各プラットフォームのネイティブな「無効」状態へ落とすため、`enabled` 属性として観測できる。
	 *
	 * @returns 押下可能なら true / 無効なら false / **属性自体が取れなかった場合は null**
	 *          （プラットフォーム差で欠ける可能性があるため、呼び出し側が「観測できなかった」と
	 *          「押せてしまう」を区別できるようにする）
	 */
	async isSubmitButtonEnabled(): Promise<boolean | null> {
		// getAttributes() の戻り値は iOS / Android・単一 / 複数一致で型が分かれるため、
		// SearchScreen / ResultScreen と同じく必要なキーだけに絞ってキャストする
		const attributes = (await element(this.submitButton).getAttributes()) as { enabled?: boolean };
		return attributes.enabled ?? null;
	}

	/**
	 * 投稿が完了してフォームが閉じたことを検証する。
	 *
	 * 成功時は `showSnackbar(Map.alerts.reviewSuccess)` のあと `onCancel()` が呼ばれてフォームが閉じる
	 * （`ReviewForm.tsx` の handleSubmit）。スナックバー文言はロケール依存なので、
	 * **フォームが閉じたこと**をユーザーから観測できる成功の証跡として使う。
	 */
	async expectFormClosed(timeout: number = DEFAULT_TIMEOUT): Promise<void> {
		await waitUntilGone(this.submitButton, timeout);
	}

	// ── #1403 (PR1) 3 ビュー（Map / リスト / Calendar）の切替 ──────────────────
	//
	// `index.tsx` は 3 ルートに分けず **1 ルート + `?view=`** で切り替える（#1396 §2-2）。
	// さらに一度訪問したビューはアンマウントせず `display: "none"` で隠すだけである（M-1）。
	// そのため「今どのビューか」は **存在（toExist）ではなく可視（toBeVisible）** で見ること。
	// `waitUntilGone`（= not.toExist）を使うと keep-alive されたビューを検出できず、
	// 「切り替わっていないのに緑」になる。

	/** ビュー切替ボタン（testID: my-dishes-view-<view>） */
	viewButton(view: MyDishesViewName): Detox.NativeMatcher {
		return by.id(`my-dishes-view-${view}`);
	}

	/** ビューの器（testID: my-dishes-<view>-view）。未訪問のビューはまだマウントされていない */
	view(view: MyDishesViewName): Detox.NativeMatcher {
		return by.id(`my-dishes-${view}-view`);
	}

	/**
	 * #1579 そのビューが **マウントされているか**（見えているかではない）を見る印。
	 *
	 * ⚠️ **`view()` の `toExist()` で代用しないこと。** 隠れている器は
	 * `display: "none"` になり、React Native はそれをネイティブのビュー階層から外すので、
	 * **Detox からは «無い» ものになる**（コンポーネント自体は生きていて、
	 * viewport や スクロール位置は保たれている）。ここを取り違えて
	 * `waitUntilExists(view("list"))` と書いていたため、3 夜連続で 25 秒待って落ちていた。
	 */
	mountedMarker(view: MyDishesViewName) {
		return by.id(`my-dishes-${view}-mounted`);
	}

	/**
	 * そのビューが見えていることを判定する部品。**どれか 1 つ**が見えていれば、そのビューが見えている。
	 *
	 * #2350 器（`my-dishes-<view>-view`）だけでは判定しない。testID だけを付けた View は、React Native が中身を «子» では
	 * なく «隣» に並べるため、iOS の Detox は、中身が描かれた後の器を «中身に覆われている» と数え、«見えていない» と判定する。
	 * 読み込みの間は中身が無いので、器も残す。Calendar は、記録が無いときと失敗したときは、一覧の代わりに案内を出す
	 */
	private visibleParts(view: MyDishesViewName): Detox.NativeMatcher[] {
		if (view === "map") return [this.mapSearchThisArea];
		if (view === "list") return [this.view(view), by.id("my-dishes-list")];
		return [this.view(view), by.id("my-dishes-calendar-list"), by.id("my-dishes-calendar-empty")];
	}

	/** ビューが見えるようになるまで待つ */
	async waitUntilViewVisible(view: MyDishesViewName, timeout: number = DEFAULT_TIMEOUT): Promise<void> {
		await waitUntil(
			async () => {
				for (const part of this.visibleParts(view)) if (await visibleNow(part, 1_000)) return true;
				return false;
			},
			{ timeout, interval: 250, description: `食べたい/食べたの ${view} ビューが見えること` },
		);
	}

	/** ビュー切替ボタンをタップして、そのビューが見えるようになるまで待つ */
	async selectView(view: MyDishesViewName, timeout: number = DEFAULT_TIMEOUT): Promise<void> {
		await tapWhenVisible(this.viewButton(view), timeout);
		await this.waitUntilViewVisible(view, timeout);
	}

	/** 指定ビューだけが見えていることを検証する（隠れている兄弟ビューは DOM に残る前提） */
	async expectOnlyViewVisible(active: MyDishesViewName, timeout: number = DEFAULT_TIMEOUT): Promise<void> {
		await this.waitUntilViewVisible(active, timeout);
		for (const other of MY_DISHES_VIEW_NAMES) {
			if (other === active) continue;
			for (const part of this.visibleParts(other)) await waitUntilNotVisible(part, timeout);
		}
	}

	// ── #1403 (PR1) 3 ビュー共有フィルタ ──────────────────────────────────────

	/** 3 ビュー共有フィルタを開くボタン（testID: my-dishes-filter-button。#1375 でゲストにも表示） */
	readonly filterButton = by.id("my-dishes-filter-button");
	/** フィルタ編集画面の本体（testID: my-dishes-filter-screen。BlurModal ではなくルート。#1396 §8-5） */
	readonly filterScreen = by.id("my-dishes-filter-screen");
	/** フィルタ編集画面の「適用する」（testID: my-dishes-filter-apply）。ここだけが store を書く */
	readonly filterApplyButton = by.id("my-dishes-filter-apply");
	/** フィルタ編集画面の戻る（`ScreenHeader` が `${testID}-back` を派生させる） */
	readonly filterBackButton = by.id("my-dishes-filter-screen-back");

	/** フィルタの状態チップ（testID: my-dishes-filter-status-<status>） */
	filterStatusChip(status: MyDishStatusName): Detox.NativeMatcher {
		return by.id(`my-dishes-filter-status-${status}`);
	}

	/** フィルタ編集画面を開く（ルートへ push される。オーバーレイではない） */
	async openFilters(timeout: number = DEFAULT_TIMEOUT): Promise<void> {
		await tapWhenVisible(this.filterButton, timeout);
		await waitUntilVisible(this.filterScreen, timeout);
	}

	/** フィルタ編集画面を「適用する」を押さずに閉じる（ドラフトは破棄される） */
	async closeFiltersWithoutApplying(timeout: number = DEFAULT_TIMEOUT): Promise<void> {
		await tapWhenVisible(this.filterBackButton, timeout);
		await waitUntilGone(this.filterScreen, timeout);
	}

	/**
	 * フィルタ編集画面で状態チップを選び、「適用する」で確定して元のビューへ戻る。
	 *
	 * ⚠️ チップ押下は **ドラフト**を書くだけで、3 ビュー共有の store を書くのは
	 * 「適用する」だけである（#1396 filters.tsx）。ここを分けて呼べるようにしない
	 * （押すたびに約 964MB の `dish_reviews` へクエリが飛ぶ形をテストから作らないため）。
	 */
	async applyStatusFilter(status: MyDishStatusName, timeout: number = DEFAULT_TIMEOUT): Promise<void> {
		await this.openFilters(timeout);
		await tapWhenVisible(this.filterStatusChip(status), timeout);
		await tapWhenVisible(this.filterApplyButton, timeout);
		await waitUntilGone(this.filterScreen, timeout);
	}

	/**
	 * フィルタ編集画面を開き直して、状態チップが選択済みのままかを読む。
	 *
	 * Detox には `accessibilityState` を直接検証するマッチャが無い（utils/waits.ts の `waitUntil` 参照）ため、
	 * `getAttributes()` から `selected` を読む。`Chip`（filters.tsx）は
	 * `accessibilityState={{ selected }}` を `TouchableOpacity` へ渡しており、
	 * React Native がこれを各プラットフォームのネイティブな「選択」状態へ落とす。
	 *
	 * @returns 選択済みなら true / 未選択なら false / **属性自体が取れなかった場合は null**
	 *          （プラットフォーム差で欠ける可能性があるため、呼び出し側が「観測できなかった」と
	 *          「選択が消えた」を区別できるようにする）
	 */
	async isFilterStatusSelected(status: MyDishStatusName): Promise<boolean | null> {
		/*
		 ⚠️ **`getAttributes().selected` で読まないこと。**

		 状態は `accessibilityState.selected` に載るが、**Android の Detox では属性として
		 上がってこない**ため、ここは常に `null`（判定不能）を返していた。呼び出し側は
		 `null !== true` で落ちるので、**フィルタが正しく効いていてもテストは失敗する**
		 （#1579・3 夜連続）。`SettingsScreen.themeOptionCheck` と
		 `NotificationSettingsSection.readStateSignature` に同じ注意がある。

		 アプリ側が «選択済みのときだけ居る印»（`-selected`）を描くので、その有無で読む。
		 ⚠️ 戻り値の型は `boolean | null` のままにしてある。**印が見つからない = 未選択**
		    と断言できるのは、印が «選択済みなら必ず在る» ことに依っている。将来
		    印を消したら、また判定不能へ戻す（`null` を返す）こと。
		*/
		return existsNow(by.id(`my-dishes-filter-status-${status}-selected`));
	}
}

/** 3 ビューの名前（app-expo/app/[locale]/(tabs)/my-dishes/index.tsx の `MY_DISHES_VIEWS` と対応） */
export const MY_DISHES_VIEW_NAMES = ["map", "list", "calendar"] as const;

export type MyDishesViewName = (typeof MY_DISHES_VIEW_NAMES)[number];

/** `MyDishStatus`（shared/api/v1/dto）と対応する状態フィルタの値 */
export type MyDishStatusName = "want" | "eaten";
