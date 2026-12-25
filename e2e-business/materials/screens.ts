import catalog from "../../catalog/screens.json";
import { DAY, KEY, TOKEN, WAIT_TOKEN } from "../support/guestPages";
import { SCREENS } from "../support/screens";
import { app, consumerSite, guest, site, store, type Open } from "./open";

/**
 * 画面キャプチャ資料の一覧。画面を追加・変更した場合は、このファイルだけを変更する。
 *
 * - 章はフロントエンドごと、章の中は利用者が業務を行う順に並べる
 * - catalog にある画面は、shots か omitted のどちらかに必ず記載する（記載が無い場合は、撮影を開始しない）
 * - isPublic は、第三者が閲覧してよい画面だけに付ける。基準は、店舗向け紹介サイトで「利用できます」と
 *   掲載している機能（app-business/app/features/lp/config.ts）と、公開中のアプリの画面とする
 */
export type Device = "pc" | "phone";
export type Shot = {
	/** 画像の名前と、資料の中のリンクになる */
	id: string;
	title: string;
	/** 画面でできることを 1 文で書く */
	text: string;
	open: Open;
	/** 業務の流れの図に載せる場合の段階（STAGES のいずれか） */
	stage?: string;
	/** 省略時は PC とスマートフォンの両方 */
	on?: readonly Device[];
	/** 対応する catalog の画面。省略時は id と同じ */
	covers?: string;
	isPublic?: boolean;
};
export type Chapter = {
	key: string;
	name: string;
	/** 章の色（白い文字とのコントラスト比 4.5 以上）と、淡い背景の色 */
	color: string;
	tint: string;
	users: string;
	lead: string;
	groups: readonly { title: string; shots: readonly Shot[] }[];
	/** 掲載の漏れを確認する対象の一覧 */
	catalog?: readonly string[];
	omitted?: readonly { title: string; ids: readonly (string | RegExp)[]; reason: string }[];
};

export const STAGES = [
	"導入の検討",
	"料理と店舗の検索",
	"店舗とメニューの登録",
	"予約の受付",
	"台帳と配席",
	"来店",
	"分析",
	"集客",
];

const phone = ["phone"] as const;
const fromStore = (id: string, title: string, text: string, rest: Partial<Shot> = {}): Shot => ({
	id,
	title,
	text,
	open: store(id),
	...rest,
});
const isPublic = true;

export const CHAPTERS: readonly Chapter[] = [
	{
		key: "consumer",
		name: "一般向けアプリ",
		color: "#D0401F",
		tint: "#FDEEE9",
		users: "飲食店を探す一般の利用者",
		lead: "料理を選択してから店舗を決め、予約と記録までを 1 つのアプリで行う。画像は web 版で撮影した。",
		groups: [
			{
				title: "検索",
				shots: [
					{
						id: "app-search",
						covers: "search-form",
						title: "料理の検索",
						text: "場所・時間帯・同行者・価格帯を指定して検索する。",
						open: app("/ja-JP/search", "だれと行く？"),
						on: phone,
						stage: "料理と店舗の検索",
						isPublic,
					},
				],
			},
		],
		catalog: catalog.screens.map((screen) => screen.id),
		omitted: [
			{
				title: "検索の途中の状態、初回の案内、英語の表示",
				ids: [/^search-form-/, /^onboarding-/, /-tutorial-/],
				reason: "「料理の検索」と同じ画面の別の状態、または操作の案内のため。",
			},
			{
				title: "料理の提案、検索結果、グループ投票、保存した料理、投稿",
				ids: [
					/^search-(dishCategories|result|group)/,
					/^my-dishes/,
					/^profile-/,
					/^review-/,
					/^notifications/,
					"posts",
				],
				reason: "見本の写真を含む応答が、撮影の仕組みに未登録のため。個別の撮影は evidence-video で行う。",
			},
			{
				title: "予約、店舗のメニュー・写真・動画",
				ids: [/^restaurant-/, /^booking/],
				reason: "見本の店舗と予約の応答が、撮影の仕組みに未登録のため。",
			},
			{
				title: "ログイン、規約、エラーの表示、転送だけの画面",
				ids: [/^auth-/, /^legal-/, "not-found", "store-redirect"],
				reason: "主要な業務の流れに含まれないため。",
			},
			{ title: "協力タスクと運営の作業", ids: [/^contribution-/], reason: "社内の作業に使用する画面のため。" },
		],
	},
	{
		key: "guest",
		name: "お客様の予約ページ",
		color: "#1C8453",
		tint: "#E8F5EE",
		users: "アプリを利用しない予約のお客様",
		lead: "店舗の URL または QR コードから、会員登録をせずに予約・変更・キャンセルを行う。",
		groups: [
			{
				title: "予約",
				shots: [
					{
						id: "guest-booking",
						title: "予約（人数・日付・時刻）",
						text: "空席のある日付と時刻から選択して予約する。",
						open: guest(`/r/${KEY}?date=${DAY}&party=2`, "19:00"),
						stage: "予約の受付",
						isPublic,
					},
					{
						id: "guest-full",
						title: "予約（満席の日）",
						text: "満席の日に、別の日とキャンセル待ちを案内する。",
						open: guest(`/r/${KEY}?date=${DAY}&party=2`, /は満席です/, { booking: "full" }),
						on: phone,
						isPublic,
					},
				],
			},
			{
				title: "予約の確認と変更",
				shots: [
					{
						id: "guest-manage",
						title: "ご予約内容",
						text: "確認の URL から、変更・キャンセル・電話へ進む。",
						open: guest(`/m/${TOKEN}`, "ご予約内容"),
						stage: "来店",
						isPublic,
					},
					{
						id: "guest-waitlist",
						title: "キャンセル待ちの空席の連絡",
						text: "確保した席と回答の期限を示し、そのまま予約できる。",
						open: guest(`/m/${WAIT_TOKEN}`, "お席が空きました", { wait: "notified" }),
						on: phone,
						isPublic,
					},
				],
			},
		],
	},
	{
		key: "store",
		name: "店舗管理画面",
		color: "#2E4EC4",
		tint: "#EBEFFB",
		users: "店舗のオーナー・店長・スタッフ",
		lead: "店舗ページ・メニュー・予約の受付・予約台帳・分析を 1 つの管理画面で行う。",
		groups: [
			{
				title: "店舗ページとメニュー",
				shots: [
					fromStore("photos", "写真", "外観・内観・料理の写真を登録し、表示の順序を設定する。", { isPublic }),
					fromStore("videos", "動画・投稿", "SNS の投稿とお客様の投稿を、店舗ページに掲載する。", { isPublic }),
					fromStore("news", "お知らせ", "季節の料理や臨時休業を、期間を指定して掲載する。", { isPublic }),
					fromStore("voices", "口コミ", "口コミを確認し、店舗から返信する。", { isPublic }),
					fromStore("menus", "メニュー", "公開中と下書きのメニューを一覧で表示する。", { isPublic }),
					fromStore("menu", "メニューの編集", "品目・価格・売り切れを編集する。", {
						stage: "店舗とメニューの登録",
						isPublic,
					}),
					fromStore("menu-import", "写真からのメニューの登録", "メニュー表の写真から、品目と価格を読み取る。"),
					fromStore("courses", "コース", "予約時に選択できるコースの内容・価格・受付条件を設定する。", { isPublic }),
				],
			},
			{
				title: "予約の受付",
				shots: [
					fromStore("home", "ホーム", "本日の予約と、対応が必要な予約を表示する。", { isPublic }),
					fromStore(
						"reservation-new",
						"予約の登録",
						"人数・日時・お客様の情報を入力し、配席の結果を確認して登録する。",
						{
							stage: "予約の受付",
							isPublic,
						},
					),
					fromStore("availability", "空席・受付停止", "時間帯ごとの空席を確認し、ネット予約の受付を停止する。", {
						isPublic,
					}),
					fromStore("waitlist", "順番待ち", "店頭で待つお客様と、案内の見込みの時刻を管理する。", { isPublic }),
					fromStore("waitlist-cancellation", "キャンセル待ち", "満席の時間帯の空席を待つお客様を管理する。", {
						isPublic,
					}),
				],
			},
			{
				title: "予約台帳と当日の運用",
				shots: [
					fromStore("ledger-list", "予約台帳（リスト）", "予約を時刻の順に表示し、着席と退店を記録する。", {
						isPublic,
					}),
					fromStore(
						"timeline",
						"予約台帳（タイムライン）",
						"卓ごとの予約を時間軸で表示し、ドラッグして卓と時刻を変更する。",
						{ stage: "台帳と配席", isPublic },
					),
					fromStore("floor", "予約台帳（フロア）", "卓の配置図で、着席中・空席・次の予約を表示する。", {
						stage: "台帳と配席",
						isPublic,
					}),
					fromStore("calendar", "予約台帳（カレンダー）", "日ごとの組数・人数と、残りの卓を表示する。", { isPublic }),
					fromStore("seating", "配席の確認", "自動配席の案を確認し、配席を確定する。", { isPublic }),
					fromStore("reservation", "予約の詳細", "着席・会計・退店を記録し、日時・卓・要望を変更する。", {
						stage: "来店",
						isPublic,
					}),
					fromStore("notes", "連絡事項", "スタッフへ共有する当日の連絡を登録し、確認の状況を記録する。", { isPublic }),
					fromStore("print", "予約一覧の印刷", "受付・厨房・ホールの用途別に、予約の一覧を印刷する。", { isPublic }),
				],
			},
			{
				title: "分析と集客",
				shots: [
					fromStore("analytics-week", "週間レポート", "1 週間の来店人数と、今後の予約を表示する。", {
						stage: "分析",
						isPublic,
					}),
					fromStore("analytics-reservations", "予約の分析", "予約経路とキャンセルの推移を表示する。", { isPublic }),
					fromStore("analytics-discovery", "掲載実績", "店舗ページの表示から予約までの実績を表示する。", { isPublic }),
					fromStore("coupons", "クーポン", "店舗ページと予約ページに表示するクーポンを作成する。", {
						stage: "集客",
						isPublic,
					}),
				],
			},
		],
		catalog: SCREENS.map((screen) => screen.name),
		omitted: [
			{
				title: "通話の一覧・詳細・設定",
				ids: ["calls", "call", "calls-try", "settings-voice"],
				reason: "利用者を限定している機能のため。",
			},
			{
				title: "店舗情報の修正依頼、クーポンの利用の記録",
				ids: ["voice-reports", "coupon-uses"],
				reason: "「口コミ」「クーポン」の画面の中の別の表示のため。",
			},
		],
	},
	{
		key: "lpStore",
		name: "店舗向け紹介サイト",
		color: "#9A6417",
		tint: "#F8F1E4",
		users: "導入を検討する飲食店",
		lead: "予約台帳の特長と提供状況を説明し、見本の台帳の操作と導入の申込みへ案内する。",
		groups: [
			{
				title: "紹介と申込み",
				shots: [
					{
						id: "site-home",
						title: "トップ",
						text: "予約台帳の特長を説明し、申込みへ案内する。",
						open: site("/"),
						stage: "導入の検討",
						isPublic,
					},
					{
						id: "site-features",
						title: "機能と提供状況",
						text: "利用できる機能と、準備中の機能を表示する。",
						open: site("/features"),
						isPublic,
					},
					{
						id: "site-flow",
						title: "導入の流れ",
						text: "申込みからネット予約の公開までの手順を説明する。",
						open: site("/flow"),
						isPublic,
					},
				],
			},
		],
	},
	{
		key: "lpConsumer",
		name: "一般向け紹介サイト",
		color: "#C2417C",
		tint: "#FAEBF2",
		users: "アプリの利用を検討する一般の利用者",
		lead: "料理の写真から店舗を決める使い方を示し、アプリの入手先へ案内する。",
		groups: [
			{
				title: "紹介",
				shots: [
					{
						id: "consumer-site",
						title: "トップ",
						text: "アプリの使い方を示し、入手先へ案内する。",
						open: consumerSite(),
						stage: "導入の検討",
						isPublic,
					},
				],
			},
		],
	},
];
