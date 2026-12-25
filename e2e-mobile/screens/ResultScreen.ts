import {
	DEFAULT_TIMEOUT,
	by,
	device,
	element,
	elementAt,
	tapWhenVisible,
	visibleNow,
	waitFor,
	waitUntil,
	waitUntilNotVisible,
	waitUntilVisible,
} from "../fixtures/e2e";
import { tapAtScreenPosition } from "../utils/screenTap";

/**
 * 🍽 検索結果フィード画面（料理メディアのフィード / マップ）の Screen Object
 *
 * 対応画面: app-expo/app/[locale]/(tabs)/search/result.tsx
 * 対応する e2e-web の Page Object: e2e-web/pages/ResultPage.ts
 *
 * ## 画面表示の観測点
 * この画面には静的な見出しテキストが無く（表示されるのは動的な料理メディアのみ）、
 * 画面到達の判定は閉じるボタン (`result-close-button`) の可視性で行う（e2e-web と同じ判断）。
 *
 * ## 閉じたときの戻り先
 * `useSearchResult.handleClose` は `router.back()` を呼ぶ。ナビゲーション履歴は
 * 検索 → トピック → 結果 と積まれているため、**1 回閉じた戻り先はトピック画面**になる。
 *
 * ## いいね / 保存の状態検証について（#1031 確定判断 B1）
 * `dish-action-like` / `dish-action-save` の **選択状態**（いいね済みかどうか）は、app-expo 側で
 * `aria-selected` と SVG の塗り色でしか表現されておらず、Detox には
 * `accessibilityState` を検証する API が無いため現時点では検証できない。
 * 状態を反映する testID の追加後に、@mutation テスト（PR-6）側で検証する。
 * ここではフィード上のアクションを**タップできる**ところまでをヘルパとして提供する。
 */
/**
 * #1579 / #1742 **カルーセル・フィードの «いま真ん中のカード» の子孫へ限定する。**
 *
 * `DishMediaFeed` は前後のセルも描くので、`dish-action-*` のような «カードの中にあるもの» は
 * 素の `by.id()` だと複数一致し、`atIndex(0)` は **画面端で切れている隣のカード**を掴む。
 * Detox の `toBeVisible()` は «自分の面積の 75% 以上» を要求するため、切れているビューは
 * **永遠に条件を満たさない**（＝ 25 秒待って落ちる）。
 *
 * ⚠️ **カードの器（`dish-media-card-active`）で `withAncestor` する手は効かなかった。**
 * 実測（run 34443948019）で «その祖先を持つ `dish-action-like` は 1 つも無い» になる。
 * 器の View は RN の view flattening でネイティブ階層に残らないことがあり、祖先として辿れない。
 * **押せるもの自身に印を付ける**（アプリ側が前面のカードにだけ `-active` を付ける）。
 * #1579 で通知トグル・keep-alive・フィルタチップに使ったのと同じやり方である。
 *
 * ⚠️ **定義はここ 1 箇所だけにすること。** 各 spec へ書き写すと、片方だけ直った状態が残る。
 * `app-expo/scripts/assert-carousel-locator-scope.mjs` がこの規約を機械で縛っている。
 */
export const activeCardChild = (testId: string): Detox.NativeMatcher => by.id(`${testId}-active`);

/** #1579 «いま真ん中のカード» のいいねボタン（spec から到達判定に使う） */
export const ACTIVE_CARD_LIKE = activeCardChild("dish-action-like");

export class ResultScreen {
	/** 結果画面を閉じるボタン（トピック画面へ戻る） */
	readonly closeButton = by.id("result-close-button");
	/**
	 * いいねボタン。**いま真ん中に見えているカードのものへ限定する。**
	 *
	 * #1579 【バグ】ここは長らく `by.id("dish-action-like")` + `atIndex(0)` だった。
	 * カルーセルは前後のセルも描くので、index 0 は **画面端で切れている隣のカード**を掴む。
	 * Detox の `toBeVisible()` は «自分の面積の 75% 以上が見えていること» を要求するため、
	 * 切れているボタンは **永遠に条件を満たさず 25 秒待って落ちる**。
	 * 09-09 夜間では `reaction-rollback` の 3 件と `dish-media-unarrived-excluded` が
	 * これで落ちていた（失敗のコマに «前後のカードのレールが画面端で切れている» が写っている）。
	 *
	 * ⚠️ **同じ注意は下の `activeCard` に #1742 で既に書かれていた**のに、こちらの 2 つが
	 * 古い «atIndex で絞ること» のままだった。**片方だけ直すと、もう片方が残る。**
	 */
	readonly likeButton = ACTIVE_CARD_LIKE;
	/** 保存ボタン（⚠️ 同上。active なカードに限定する） */
	readonly saveButton = activeCardChild("dish-action-save");
	/**
	 * #1742 いま真ん中に見えているカード。押すと «このお店、気になる？» の ActionSheet が開く。
	 *
	 * ⚠️ カルーセルは前後のセルも描くので、**active でないカード（testID は `dish-media-card`）を
	 * 掴まないこと**。画面内に 75% 見えておらず Detox が押せない。
	 */
	readonly activeCard = by.id("dish-media-card-active");
	/**
	 * #1742 カード押下で開く ActionSheet の見出し（`ActionSheet.title`）。
	 *
	 * ⚠️ このシートは `@expo/react-native-action-sheet` がライブラリ側で描くので testID を挿せない。
	 * 観測点は文言しか無い。CI はシステムロケールを ja-JP に固定している
	 * （e2e-mobile/scripts/setup-android-locale.sh）。文言を変えるときはここも直すこと。
	 */
	readonly actionSheetTitle = by.text("このお店、気になる？");
	/** #1629 «…» メニューを開くボタン。シェアと報告はこの中にある */
	// ⚠️ #1579 `dish-action-more` はまだ `-active` を出していない。前後のカードの «…» とも一致するので、
	// `openReportSheet` の index 0 が前面のカードを指す保証は無い。app-expo 側の `DishMediaMoreMenu` で
	// like / save と同じ suffix を出すまでは、この制約が残る。
	readonly moreButton = by.id("dish-action-more");
	/** 通報ボタン（#1514 SAF-01。**«…» メニューの中**。#1629 でレールから移動した） */
	readonly reportButton = by.id("dish-action-report");
	/** 通報シート本体（Modal） */
	readonly reportSheet = by.id("report-sheet");
	/** 通報シートの送信ボタン */
	readonly reportSubmitButton = by.id("report-submit");
	/** 通報の受付完了パネル */
	readonly reportAccepted = by.id("report-accepted");
	/** 受付完了パネルの閉じるボタン */
	readonly reportAcceptedCloseButton = by.id("report-accepted-close");
	/** 通報の送信失敗時に出るメッセージ（migration 未適用のときはここが出る） */
	readonly reportError = by.id("report-error");
	/**
	 * #1156 検索結果 0 件のときに出る Google Maps 退避ダイアログの「閉じる」。
	 * DialogProvider の既定 2 ボタンに付く安定 testID で、i18n のラベルに依存しない。
	 */
	readonly googleMapsFallbackCancelButton = by.id("dialog-action-cancel");
	/**
	 * #1501 いいね / 保存の API が失敗したときに出るグローバルスナックバー
	 * （SnackbarProvider の `global-snackbar`。SearchScreen も同じ testID を観測点にしている）。
	 *
	 * ⚠️ 既定で 4 秒後に自動で消える。Detox の同期機構を有効にしたまま待つと
	 * 「タイマーが終わるまで idle にならない」→「消えてから評価される」になるため、
	 * 観測する側は `device.disableSynchronization()` してから待つこと。
	 */
	readonly snackbar = by.id("global-snackbar");

	/**
	 * 結果フィードの読み込み待ちタイムアウト (ms)。
	 * トピック選択後は店舗 5 件分のリストとサムネイルの事前読み込みが走るため長めに取る。
	 */
	static readonly RESULT_TIMEOUT = 90_000;

	/**
	 * 「結果フィードが表示された」と判定する前に、その状態が続いていることを確かめる時間 (ms)。
	 * 0 件時は退避ダイアログの表示と `handleClose()` が同じ commit の直後に走るため、
	 * この程度の猶予があれば「一瞬見えただけ」と「本当に表示された」を区別できる。
	 */
	static readonly SETTLE_MS = 2_000;

	/**
	 * 結果画面が表示されていることを検証する。
	 *
	 * @param timeout タイムアウト (ms)
	 * @失敗時 期限内に閉じるボタンが見えなければ Detox の例外を投げる
	 */
	async expectLoaded(timeout: number = ResultScreen.RESULT_TIMEOUT): Promise<void> {
		await waitFor(element(this.closeButton)).toBeVisible().withTimeout(timeout);
	}

	/**
	 * #1156 トピック選択後に成立しうる 2 つの結末のうち、どちらになったかを待って返す。
	 *
	 * ## なぜ必要か
	 * このフィードは dev の実 API を叩くため、選んだ料理カテゴリに表示できる店舗が
	 * 1 件も無いことがある。その場合 `search/result.tsx` は Google Maps への退避
	 * ダイアログを出したうえで **即座に `handleClose()` でトピック画面へ戻す**（#828）。
	 * つまり 0 件のときは `result-close-button` が可視になることは無く、
	 * `expectLoaded` は 90 秒待って必ずタイムアウトする。
	 *
	 * 実際に run 31074793886 の Android がこれで落ちた（同じ commit の別 run は成功）。
	 * 「結果が返る日は緑・返らない日は赤」という実 API のデータ依存フレーキーになるため、
	 * どちらの結末になったかを判別できるようにして、テスト側で扱えるようにする。
	 *
	 * ## 「閉じるボタンが見えた」だけで result と判定してはいけない理由
	 * `result.tsx` の 0 件判定は **描画のあとの `useEffect`** で走る。読み込み中は
	 * `RestaurantLoading` が `absoluteFill` + `zIndex: 9999` で全面を覆っているが、
	 * 0 件が確定して `isLoading` が false になった瞬間にその覆いが外れるため、
	 * 「退避ダイアログが出て `handleClose()` が効くまで」のごく短い間だけ
	 * `result-close-button` が可視になる窓がある。
	 *
	 * 実際 run 31094008189 の iOS はこの窓を踏み、`waitForResultOrFallback` が "result" を
	 * 返した直後に画面ごと消えて `close()` が 25 秒タイムアウトした。
	 * そこで **「見えた」ではなく「見え続けている」** ことを確認してから result と判定する。
	 *
	 * @returns "result" = 結果フィードが表示された / "fallback" = 0 件で退避ダイアログが出た
	 */
	async waitForResultOrFallback(timeout: number = ResultScreen.RESULT_TIMEOUT): Promise<"result" | "fallback"> {
		let outcome: "result" | "fallback" | null = null;

		await waitUntil(
			async () => {
				// 退避ダイアログは終着状態（この後の遷移で消えたりしない）なので先に見る。
				if (await visibleNow(this.googleMapsFallbackCancelButton, 1_000)) {
					outcome = "fallback";
					return true;
				}
				if (!(await visibleNow(this.closeButton, 1_000))) return false;

				// 0 件確定の瞬間にだけ現れる「一瞬だけ閉じるボタンが見える」窓を除外する。
				await new Promise((resolve) => setTimeout(resolve, ResultScreen.SETTLE_MS));

				if (await visibleNow(this.googleMapsFallbackCancelButton, 1_000)) {
					outcome = "fallback";
					return true;
				}
				if (await visibleNow(this.closeButton, 1_000)) {
					outcome = "result";
					return true;
				}
				return false;
			},
			{ timeout, description: "結果フィードの表示、または 0 件時の Google Maps 退避ダイアログ" },
		);

		// waitUntil は成立時に必ず outcome を埋めてから true を返す
		return outcome as unknown as "result" | "fallback";
	}

	/**
	 * 0 件時の Google Maps 退避ダイアログを「閉じる」で閉じる。
	 *
	 * `dialog-action-cancel` は DialogProvider の既定 2 ボタンに付いている安定 testID で、
	 * ラベル（i18n）に依存しない。
	 */
	async dismissGoogleMapsFallback(): Promise<void> {
		await tapWhenVisible(this.googleMapsFallbackCancelButton);
		await waitUntilNotVisible(this.googleMapsFallbackCancelButton);
	}

	/** 結果画面を閉じてトピック画面へ戻る */
	async close(): Promise<void> {
		await tapWhenVisible(this.closeButton);
	}

	/**
	 * 表示中の料理メディアの「いいね」をタップする。
	 * ⚠️ 書き込みを伴うため @mutation（Tier 3）でのみ使うこと。
	 *
	 * @param index フィード内の何枚目のカードか（既定 0 = 表示中のカード）
	 */
	async like(index = 0): Promise<void> {
		await tapCardActionWhenVisible(this.likeButton, "dish-action-like-active", index);
	}

	/**
	 * 表示中の料理メディアの「保存」をタップする。
	 * ⚠️ 書き込みを伴うため @mutation（Tier 3）でのみ使うこと。
	 *
	 * @param index フィード内の何枚目のカードか（既定 0 = 表示中のカード）
	 */
	async save(index = 0): Promise<void> {
		await tapCardActionWhenVisible(this.saveButton, "dish-action-save-active", index);
	}

	/**
	 * いいねボタンの accessibilityLabel を読み取る。
	 *
	 * #1031 【設計】B1 の回避策: いいね済みかどうかは `aria-selected` と SVG の塗り色でしか
	 * 表現されておらず、Detox には `accessibilityState` を検証する API が無い。
	 * ただし app-expo 側が **状態別の accessibilityLabel**
	 * （`DishMediaContent.accessibility.likeActive` / `likeInactive`）を付けているため、
	 * `getAttributes()` でラベルを読めば状態を観測できる。
	 */
	async likeLabel(index = 0): Promise<string> {
		return readLabel(this.likeButton, index);
	}

	/** 保存ボタンの accessibilityLabel を読み取る（likeLabel と同じ仕組み） */
	async saveLabel(index = 0): Promise<string> {
		return readLabel(this.saveButton, index);
	}

	/* ------------------------------------------------------------------ */
	/*                    通報（#1514 / SAF-01）                           */
	/* ------------------------------------------------------------------ */

	/**
	 * 表示中の料理メディアの「報告」をタップして通報シートを開く。
	 * ⚠️ ここから先は dev DB へ書き込むため @mutation（Tier 3）でのみ使うこと。
	 *
	 * @param index フィード内の何枚目のカードか（既定 0 = 表示中のカード）
	 */
	async openReportSheet(index = 0): Promise<void> {
		// #1629 通報はレール直置きから «…» メニューの中へ移った。先にメニューを開く
		// #1963 «…» もいいね・保存と同じカードの中にあり、同じ理由で要素を指定したタップが通らない
		await tapCardActionWhenVisible(this.moreButton, "dish-action-more", index);
		await tapWhenVisible(this.reportButton, DEFAULT_TIMEOUT, 0);
		await waitFor(element(this.reportSheet)).toBeVisible().withTimeout(DEFAULT_TIMEOUT);
	}

	/**
	 * 通報理由を選ぶ。
	 *
	 * testID は `report-reason-<コード>` で、コードは
	 * shared/api/v1/constants/contentReports.ts の CONTENT_REPORT_REASON_CODES と同じ集合。
	 */
	async chooseReportReason(code: string): Promise<void> {
		await tapWhenVisible(by.id(`report-reason-${code}`));
	}

	/**
	 * 通報理由の accessibilityLabel を読み取る。
	 *
	 * #1031 と同じ回避策: 選択状態は `aria-selected` と色でしか表現されておらず、
	 * Detox には `accessibilityState` を検証する API が無い。app-expo 側が
	 * 状態別のラベル（`Report.accessibility.reason` / `reasonSelected`）を付けているため、
	 * `getAttributes()` でラベルを読めば «選ばれたか» を観測できる。
	 */
	async reportReasonLabel(code: string): Promise<string> {
		return readLabel(by.id(`report-reason-${code}`), 0);
	}

	/** 通報を送信する */
	async submitReport(): Promise<void> {
		await tapWhenVisible(this.reportSubmitButton);
	}

	/**
	 * 送信後の結末を待って返す。
	 *
	 * `content_reports` の migration が dev へ未適用のあいだは送信が必ず失敗し、
	 * 受付完了ではなく `report-error` が出る。どちらになったか区別できないと
	 * 「90 秒待って落ちる」だけになり、原因が読めない。
	 *
	 * @returns "accepted" = 受付完了 / "error" = 送信失敗（migration 未適用など）
	 */
	async waitForReportOutcome(timeout: number = DEFAULT_TIMEOUT): Promise<"accepted" | "error"> {
		let outcome: "accepted" | "error" | null = null;

		await waitUntil(
			async () => {
				if (await visibleNow(this.reportAccepted, 1_000)) {
					outcome = "accepted";
					return true;
				}
				if (await visibleNow(this.reportError, 1_000)) {
					outcome = "error";
					return true;
				}
				return false;
			},
			{ timeout, description: "通報の受付完了、または送信失敗メッセージ" },
		);

		return outcome as unknown as "accepted" | "error";
	}

	/** 受付完了パネルを閉じる */
	async closeReportAccepted(): Promise<void> {
		await tapWhenVisible(this.reportAcceptedCloseButton);
		await waitUntilNotVisible(this.reportSheet);
	}

	/**
	 * いいねボタンのラベルが `from` から変化するまで待ち、変化後のラベルを返す。
	 *
	 * ラベルは `{{name}}にいいね` / `{{name}}のいいねを解除` のように **店名が差し込まれた i18n 文字列**で、
	 * 店名は AI が選ぶため事前に確定できない。そこで文字列そのものを期待値にせず
	 * 「タップ前後で変化したこと」を検証する。こうすると ja-JP 以外のロケールでも成立する。
	 */
	async waitForLikeLabelChange(from: string, index = 0, timeout: number = DEFAULT_TIMEOUT): Promise<string> {
		await waitUntil(async () => (await this.likeLabel(index)) !== from, {
			timeout,
			description: "いいねボタンのラベル変化",
		});
		return this.likeLabel(index);
	}

	/** 保存ボタンのラベルが `from` から変化するまで待ち、変化後のラベルを返す（waitForLikeLabelChange と同じ考え方） */
	async waitForSaveLabelChange(from: string, index = 0, timeout: number = DEFAULT_TIMEOUT): Promise<string> {
		await waitUntil(async () => (await this.saveLabel(index)) !== from, {
			timeout,
			description: "保存ボタンのラベル変化",
		});
		return this.saveLabel(index);
	}
}

/**
 * 指定要素の accessibilityLabel を取得する。
 *
 * `getAttributes()` の戻り値は iOS / Android・単一 / 複数一致で型が分かれるが、
 * `atIndex()` で 1 件に絞っているため `label` を持つ形にしかならない。
 * 型定義がその絞り込みを表現できないので、ここで局所的に吸収する。
 */
/**
 * #1579 カードのアクションに要求する可視率（既定は 75%）。
 *
 * **実測値にもとづく。** [run 34451215673](https://github.com/Ayato-kosaka/nanitabeyo/actions/runs/34451215673)
 * で、いいねボタンは `visible:true` / `alpha:1` / `enabled:true` / frame も画面内
 *（239,359,36,36 @ 320×640）でありながら、**通る最大の可視率が 74%** だった（4 回とも同じ）。
 * つまり «隠れている» のではなく **既定の 75% に 1 ポイント届かない**だけである。
 *
 * #1963 74% になるのは、カードを 0.85 倍で表示しているためである（36px のボタンが画面上で 31px。
 * 31² ÷ 36² = 74%）。ボタンは全体が見えており、タップ領域も欠けていない。
 *
 * ⚠️ **これが効くのは «見えているか» を見るアサーションだけである。**
 * 要素を指定したタップは Espresso 側で 75% を要求し、`toBeVisible(pct)` では変えられない
 * （実測: `Action will not be performed because the target view does not match ...
 * covers at least <75> percent`）。タップは {@link tapAtScreenPosition} で座標を指定して行う。
 * 60% にしたのは、**本当にレールが覆われる後退（半分以上隠れる等）はきちんと赤くする**ため。
 * ここを 1% などにすると «見えていなくても通る» テストになり、#1579 で潰してきた
 * «落ちないテスト» を自分で作ることになる。
 */
export const CARD_ACTION_VISIBLE_PERCENT = 60;

/**
 * #1579 カードのアクションをタップする。**落ちたときに «なぜ押せなかったか» を自分で吐く。**
 *
 * `toBeVisible()` は «自分の面積の 75% 以上が見えていること» を要求する。これを満たせないとき、
 * 素の失敗メッセージは «25 秒待っても一致しなかった» としか言わないので、
 * «そもそも居ないのか / 居るが隠れているのか / 何枚一致しているのか» が区別できない。
 *
 * 実際 #1579 では、この区別が付かないまま **2 回続けて見当違いの直し方をした**
 *（①カードの器へ `withAncestor` → 祖先が階層に無く «1 つも無い»／
 *   ②押すもの自身へ `-active` → 一意にはなったが 75% を満たさないまま）。
 * 3 回目を勘で当てにいかないための計装である。**成功時は何も出さない。**
 */
async function tapCardActionWhenVisible(
	matcher: Detox.NativeMatcher,
	testIdForDiagnostics: string,
	index: number,
): Promise<void> {
	try {
		if (device.getPlatform() === "android") {
			// #1963 縮小表示の中のボタンは、要素を指定したタップでは Espresso が実行を拒む
			await waitUntilVisible(matcher, DEFAULT_TIMEOUT, index, CARD_ACTION_VISIBLE_PERCENT);
			await tapAtScreenPosition(matcher, index);
		} else {
			await tapWhenVisible(matcher, DEFAULT_TIMEOUT, index, CARD_ACTION_VISIBLE_PERCENT);
		}
	} catch (error) {
		let diagnostics = "（属性を取得できませんでした）";
		try {
			diagnostics = JSON.stringify(await element(matcher).getAttributes());
		} catch (attributesError) {
			diagnostics = `getAttributes も失敗: ${String(attributesError)}`;
		}

		/*
		#1579 «何 % 見えているのか» を数字にする。
		Detox の `toBeVisible(pct)` は閾値を取れるので、通る一番大きい閾値を探して «実際の見え方» を出す。
		⚠️ これは原因ではなく **測定**である。数字が出てから直し方を決めること。
		*/
		let largestPassing = 0;
		for (const pct of [1, 10, 25, 50, 74]) {
			try {
				await waitFor(element(matcher)).toBeVisible(pct).withTimeout(2_000);
				largestPassing = pct;
			} catch {
				break;
			}
		}
		diagnostics += ` / 通った最大の可視率: ${largestPassing === 0 ? "1% すら通らない" : `${largestPassing}%`}（既定の要求は 75%）`;

		/*
		祖先の frame も並べる。カードごと画面外へ出ているのか、ボタンだけが隠れているのかを読み分ける。
		⚠️ frame の幅・高さは **縮小前**の値で、画面上の大きさではない（#1963 の誤読の原因）。
		*/
		for (const ancestorTestId of ["dish-media-bottom-section", "dish-media-card-active", "dish-media-card"]) {
			try {
				const attributes = await element(by.id(ancestorTestId)).getAttributes();
				diagnostics += `\n     祖先 ${ancestorTestId}: ${JSON.stringify(attributes)}`;
			} catch (ancestorError) {
				diagnostics += `\n     祖先 ${ancestorTestId}: 取得できず（${String(ancestorError).slice(0, 80)}）`;
			}
		}
		// eslint-disable-next-line no-console
		console.error(
			`⚠️ ${testIdForDiagnostics} をタップできませんでした。一致した要素の属性: ${diagnostics}\n` +
				`   （可視の要求は ${CARD_ACTION_VISIBLE_PERCENT}%。` +
				`visible / width / height / 一致数 を見て «居ないのか / 隠れているのか» を切り分けること）`,
		);
		throw error;
	}
}

async function readLabel(matcher: Detox.NativeMatcher, index: number): Promise<string> {
	const attributes = (await elementAt(matcher, index).getAttributes()) as { label?: string };
	return attributes.label ?? "";
}
