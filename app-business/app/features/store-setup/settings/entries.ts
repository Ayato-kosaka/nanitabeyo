import { findScreen, isVisible, screenPath, type Access } from "../../../nav/screens";

/** 設定の 1 つ。`path` は店舗の画面。会社の画面は `org/` で始める。`words` は、店舗で使われる別の呼び方。ほかの台帳の用語で検索しても見つかるようにする */
type Entry = { path: string; title: string; words: string };
export const ENTRIES: readonly Entry[] = [
	{ path: "settings/reception", title: "ネット予約の受付停止・再開", words: "ネット受付 web 停止 再開 オンライン" },
	{ path: "settings/reception", title: "予約の確定方法", words: "即時 承認 リクエスト 仮予約 自動確定" },
	{ path: "settings/reception", title: "ネット予約の受付人数", words: "最大 最少 上限 団体 大人数 組数" },
	{ path: "settings/reception", title: "受付締切", words: "受付締切 直前 当日 何日先 何時間前 リードタイム" },
	{ path: "settings/reception", title: "変更とキャンセルの期限", words: "取消 締切 期限 ポリシー" },
	{ path: "settings/reception", title: "滞在時間", words: "席の時間 2時間制 所要時間 利用時間 回転" },
	{ path: "settings/reception", title: "満席時の短い滞在時間の案内", words: "短縮 90分制 満席 席の時間 案内" },
	{ path: "settings/reception", title: "配席を確定する時刻", words: "締め 締める 席割り 卓割り 自動配席 開店前" },
	{ path: "settings/reception", title: "準備時間", words: "ブレイク バッファ 片付け 入れ替え 掃除" },
	{ path: "settings/reception", title: "同時刻の来店組数の上限", words: "混雑 キッチン 同時" },
	{ path: "settings/reception", title: "予約時の確認事項", words: "備考 アレルギー 質問 要望" },
	{ path: "settings/reception", title: "キャンセル待ち", words: "空席待ち ウェイティング 満席" },
	{ path: "page/hours", title: "営業時間", words: "開店 閉店 ランチ ディナー 昼 夜 深夜 定休日" },
	{ path: "page/hours", title: "ラストオーダー", words: "LO L.O. エルオー 注文 締め切り" },
	{ path: "page/hours", title: "最終入店", words: "最終受付 最後の入店 ラストイン" },
	{ path: "page/hours", title: "祝日の営業", words: "休日 連休 祭日" },
	{ path: "page/calendar", title: "休業日", words: "臨時休業 臨時の休み 休業日 年末年始 お盆 貸切 夏休み" },
	{ path: "page/calendar", title: "特別営業の時間", words: "特別な日 時短 延長 イベント" },
	{ path: "settings/floor", title: "卓名と人数", words: "テーブル 席数 定員 増やす 減らす" },
	{ path: "settings/floor", title: "配置図", words: "レイアウト フロア 並び 場所 2階" },
	{ path: "settings/floor", title: "連結する卓の組み合わせ", words: "連結 結合 くっつける 合わせる 団体" },
	{ path: "settings/floor", title: "個室・禁煙などの席種", words: "カウンター 喫煙 たばこ テラス 座敷 半個室" },
	{ path: "page/basic", title: "電話・公式サイト", words: "連絡先 番号 ホームページ URL" },
	{ path: "page/basic", title: "SNS アカウント", words: "インスタ Instagram TikTok YouTube Facebook 連携 リンク" },
	{ path: "page/basic", title: "店舗の紹介文", words: "説明 キャッチコピー 行き方 アクセス" },
	{ path: "page/basic", title: "支払い方法・設備", words: "カード 現金 駐車場 ベビーカー Wi-Fi 子ども 個室" },
	{ path: "page", title: "店名・住所の変更", words: "移転 改名 閉店 引っ越し" },
	{ path: "links", title: "予約ページの URL と QR コード", words: "リンク QRコード インスタ 印刷 SNS" },
	{ path: "settings/staff", title: "スタッフと暗証番号", words: "PIN 担当 アルバイト 追加 退職" },
	{ path: "settings/staff", title: "店舗の端末", words: "iPad タブレット 共用 レジ" },
	{ path: "settings/messages", title: "お客様への通知文", words: "文面 メール 確認 リマインド 前日" },
	{ path: "settings/notifications", title: "店舗への通知", words: "知らせ メール 音 届け先" },
	{ path: "settings/payments", title: "決済とキャンセル料", words: "事前決済 カード 預かり 無断 ノーショー" },
	{ path: "settings/integrations", title: "外部サービスとの連携", words: "予約サイト グルメサイト 同期" },
	{ path: "settings/pos", title: "レジ（POS）との連携", words: "会計 伝票 接続キー 卓の対応 埋め込み" },
	{ path: "settings/ai", title: "AI サービスとの接続", words: "ChatGPT Claude MCP コネクタ 生成AI 対話 解除" },
	{ path: "settings/voice", title: "電話 AI の応答", words: "自動応答 留守番 音声 転送 着信 電話番号" },
	{ path: "settings/voice", title: "電話 AI が応答する時間帯", words: "営業時間外 出られないとき 混雑時 自動応答" },
	{
		path: "settings/import",
		title: "顧客リストの取り込み",
		words: "インポート 移行 乗り換え CSV エクセル 顧客台帳 移す",
	},
	{
		path: "settings/import",
		title: "予約の取り込み",
		words: "インポート 移行 乗り換え CSV エクセル 予約台帳 過去の来店 移す",
	},
	{ path: "settings/import", title: "取り込みの取り消し", words: "インポート 元に戻す 削除 間違えた 履歴" },
	{ path: "page/calendar", title: "ネット予約の受付を停止する日", words: "臨時 停止日 受付停止 貸切 満席" },
	{ path: "photos", title: "店舗の写真", words: "画像 外観 内観 店内 メイン カバー 差し替え" },
	{ path: "news", title: "お知らせの掲載", words: "告知 ニュース 新着 案内 期間限定" },
	{ path: "videos", title: "動画・SNS の投稿の追加", words: "リール ショート インスタ TikTok YouTube 掲載" },
	{ path: "voices", title: "口コミへの返信", words: "レビュー 評価 コメント 通報 返信" },
	{ path: "voices", title: "店舗情報の修正依頼への回答", words: "間違い 誤り 報告 訂正" },
	{
		path: "menus",
		title: "料理と価格",
		words: "メニュー 写真 動画 画像 見出し カテゴリ ドリンク 値段 品 追加 アレルギー 翻訳 英語 公開 掲載",
	},
	{ path: "menus", title: "売り切れの設定", words: "品切れ 欠品 終了 今日だけ" },
	{
		path: "menus/import",
		title: "料理をまとめて登録",
		words: "メニュー表 写真 読み取り 撮影 貼り付け PDF CSV 表計算 インポート 取り込み AI",
	},
	{ path: "courses", title: "コースと飲み放題", words: "宴会 プラン 放題 最少人数" },
	{ path: "coupons", title: "クーポン", words: "特典 割引 サービス" },
	{ path: "org/members", title: "メンバーの招待と役割", words: "権限 ログイン 追加 退職 店長 スタッフ アカウント" },
	{ path: "org/security", title: "二段階認証とログインの管理", words: "セキュリティ パスワード 認証 必須" },
	{ path: "org/billing", title: "利用料と請求書", words: "料金 支払い カード 明細 領収書 契約" },
	{ path: "org/payouts", title: "売上の受取口座", words: "入金 振込 銀行 口座" },
	{ path: "org/audit", title: "操作履歴", words: "ログ だれが いつ 変更した人" },
];

/** ひらがなとカタカナ・全角と半角・大文字小文字を同じものとして探す */
export const normalize = (text: string) =>
	text
		.normalize("NFKC")
		.toLowerCase()
		.replace(/[ァ-ヶ]/g, (letter) => String.fromCharCode(letter.charCodeAt(0) - 0x60))
		.replace(/[\s.・]/g, "");

export type FoundEntry = {
	title: string;
	to: string;
	screenLabel: NonNullable<ReturnType<typeof findScreen>>["label"];
};

/** いまの役割で開ける画面の中から探す。語が 2 つなら、両方を含むものだけ */
export function searchEntries(text: string, storeId: string, access: Access): FoundEntry[] {
	const words = text
		.split(/[\s　]+/)
		.map(normalize)
		.filter(Boolean);
	if (words.length === 0) return [];
	return ENTRIES.flatMap((entry) => {
		const screen = findScreen(entry.path.startsWith("org/") ? `/app/${entry.path}` : `/app/${storeId}/${entry.path}`);
		if (!screen || !isVisible(screen, access)) return [];
		const all = normalize(`${entry.title}${entry.words}`);
		if (!words.every((word) => all.includes(word))) return [];
		return [{ title: entry.title, to: screenPath(screen, storeId), screenLabel: screen.label }];
	});
}
