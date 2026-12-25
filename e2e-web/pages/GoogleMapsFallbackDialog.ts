import { expect, type Locator, type Page } from "@playwright/test";

/**
 * 🗺 店舗を表示できないときの案内ダイアログの Page Object（#2234）
 *
 * 対応実装:
 * - app-expo/features/search/hooks/useGoogleMapsFallback.ts（理由ごとの文言と操作）
 * - app-expo/contexts/DialogProvider.tsx（共通ダイアログ）
 *
 * 理由は 3 つあり、主の操作が異なる。ここで扱うのは «該当する店舗が無い» 場合である。
 *
 * | 理由 | 主の操作（ok） | 副の操作（cancel） |
 * | --- | --- | --- |
 * | 該当する店舗が無い | ほかの料理を選ぶ | Google マップで開く |
 * | 通信の切断 | 再試行 | 閉じる |
 * | サーバーの失敗 | 再試行 | Google マップで開く |
 *
 * ⚠️ このダイアログはアプリ全体の Portal に描画する。該当なしの確定時は search/result 側が
 * 画面を閉じるため、ダイアログの背後は料理の選択の画面である（#828）。
 */
export class GoogleMapsFallbackDialog {
	readonly page: Page;
	/** ダイアログ本文（ja-JP: Search.googleMapsFallback.empty）。料理の名称は候補によって変わる */
	readonly message: Locator;
	/** 「ほかの料理を選ぶ」ボタン */
	readonly chooseOtherButton: Locator;
	/** 「Google マップで開く」ボタン */
	readonly mapsButton: Locator;

	constructor(page: Page) {
		this.page = page;
		this.message = page.getByText(/^近くに「.+」の店舗が見つかりませんでした。/);
		// `dialog-confirm-button` ではない。`showDialog()` は testID を明示しており、既定値は使われない（#1156）
		this.chooseOtherButton = page.getByTestId("dialog-action-ok");
		this.mapsButton = page.getByTestId("dialog-action-cancel");
	}

	/**
	 * 案内のダイアログが表示されるまで待つ。
	 *
	 * 0 件確定は「dish-media 検索 → bulk-import」の 2 リクエストを経てから決まるため、
	 * 既定の 10 秒では足りないことがある。ここだけ長めに待つ。
	 */
	async expectVisible(): Promise<void> {
		await expect(this.message).toBeVisible({ timeout: 30_000 });
		await expect(this.chooseOtherButton).toBeVisible();
		await expect(this.mapsButton).toBeVisible();
	}
}
