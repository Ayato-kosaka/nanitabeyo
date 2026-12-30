/** pay: 応援額の入力へ進む、guide: ブラウザで開く案内を表示する、null: 応援の操作を出さない */
export type SupportEntry = "pay" | "guide" | null;

/**
 * 「この店舗を応援する」を押した後の行き先。支払いを受け付けるのはブラウザ版だけで、出し分けはこの関数だけで決める。
 *
 * @param isGuideShown アプリで案内を表示する設定か（Remote Config）
 */
export const supportEntryOf = (os: string, isGuideShown: boolean): SupportEntry =>
	os === "web" ? "pay" : isGuideShown ? "guide" : null;
