import type { IconName } from "./icons";

/**
 * #2238 機能一覧。提供中の機能だけを載せ、件数もここから数える。
 * グルメサイトとの連携・POS 連携・事前決済・電話の自動応対は含めない。
 */
export type FunctionItem = {
	icon: IconName;
	/** / は、パソコンの表示で改行する位置。スマートフォンでは、改行してもよい位置 */
	name: string;
	/** スマートフォンで、改行してもよい位置が name と異なる場合だけ指定する */
	nameSp?: string;
	/** パソコンの表示で、最初に見せる代表の機能 */
	isMain?: boolean;
	/** スマートフォンの表示で、最初に見せる代表の機能。まとまりごとに 4 件 */
	isTop?: boolean;
};
export type FunctionGroup = { name: string; items: readonly FunctionItem[] };
const main = (icon: IconName, name: string): FunctionItem => ({ icon, name, isMain: true });
const top = (icon: IconName, name: string): FunctionItem => ({ icon, name, isMain: true, isTop: true });
const more = (icon: IconName, name: string): FunctionItem => ({ icon, name });

export const LEDGER_FEE = "月額制";
export const FUNCTIONS: readonly {
	id: string;
	name: string;
	fee: string;
	/** 月額の機能。料金の設定が無い間は、fee を表示しない */
	isMonthly?: boolean;
	groups: readonly FunctionGroup[];
}[] = [
	{
		id: "listing",
		name: "店舗ページの掲載",
		fee: "0円",
		groups: [
			{
				name: "店舗ページ",
				items: [
					top("clock", "店舗情報・/営業時間"),
					main("calendar-off", "祝日・/臨時休業"),
					more("image", "店内・外観/の写真"),
					main("megaphone", "お知らせ"),
				],
			},
			{
				name: "メニュー",
				items: [
					top("utensils", "メニュー掲載"),
					main("camera", "メニュー表の/写真から登録"),
					more("clipboard-list", "文章からの/一括登録"),
					top("ban", "売り切れ表示"),
					more("timer", "提供時間・/掲載期間"),
					more("japanese-yen", "価格の/一括変更"),
					more("wheat", "アレルギー/情報の表示"),
					more("list-plus", "サイズ・/トッピング"),
				],
			},
			{
				name: "アナリティクス",
				items: [
					top("eye", "店舗ページの/表示回数"),
					more("images", "投稿ごとの/表示回数"),
					more("map-pin", "地図・電話が/押された回数"),
					more("trending-up", "前の期間と/比べた増減"),
				],
			},
			{
				name: "店舗とスタッフ",
				items: [
					main("store", "複数店舗の/切り替え"),
					more("key-round", "スタッフの/操作権限"),
					more("shield-check", "二段階認証"),
					more("copy", "店舗間の/設定コピー"),
				],
			},
		],
	},
	{
		id: "ledger",
		name: "予約台帳",
		fee: LEDGER_FEE,
		isMonthly: true,
		groups: [
			{
				name: "予約の登録",
				items: [
					main("phone", "電話予約"),
					top("armchair", "自動配席"),
					main("arrow-left-right", "席の入れ替え"),
					more("lock", "卓を固定する/予約の指定"),
					main("clock-plus", "満席時の別の/時刻の案内"),
					more("users", "団体予約|（卓の連結）"),
					main("copy-x", "予約の/重複防止"),
					main("wifi-off", "通信切断時の/仮予約"),
				],
			},
			{
				name: "台帳の表示・操作",
				items: [
					top("chart-gantt", "タイムライン"),
					more("list", "リスト"),
					main("layout-grid", "フロア"),
					more("calendar-days", "カレンダー"),
					more("door-open", "着席・/退店の記録"),
					more("footprints", "ウォークイン"),
					more("hourglass", "順番待ち"),
					more("printer", "予約一覧の/印刷"),
				],
			},
			{
				name: "ネット予約",
				items: [
					{ ...top("smartphone", "ネット/予約ページ"), nameSp: "ネット予約/ページ" },
					main("soup", "アプリ予約"),
					main("book-open", "コース予約"),
					more("sofa", "席種の選択"),
					more("calendar-clock", "受付期間・/締切の設定"),
					more("circle-pause", "ネット予約の/受付停止"),
					// お客様に表示されるのは、ネット予約を受け付ける店舗のクーポンだけ
					more("ticket", "クーポンの/登録・表示"),
					main("list-ordered", "キャンセル/待ちの受付"),
					more("mail", "お客様への/予約の通知"),
				],
			},
			{
				name: "顧客と受付の管理",
				items: [
					top("contact", "顧客情報"),
					main("history", "来店履歴"),
					main("heart", "アレルギー・/好みの記録"),
					more("merge", "重複した/顧客の統合"),
					more("inbox", "受付管理|（要対応の予約）"),
					more("user-check", "担当者の/割り当て"),
					more("message-square", "スタッフ間の/連絡事項"),
					more("pencil-line", "ご要望の記録"),
				],
			},
			{
				name: "分析・設定",
				items: [
					more("file-text", "日報"),
					main("chart-column", "予約・/来店の分析"),
					more("chart-pie", "予約経路の/内訳の集計"),
					more("download", "CSVの/ダウンロード"),
					more("pencil-ruler", "卓とフロア/の設定"),
					more("timer-reset", "滞在時間設定"),
					more("arrow-up-narrow-wide", "優先する/卓の設定"),
					more("file-clock", "操作履歴"),
				],
			},
		],
	},
];
