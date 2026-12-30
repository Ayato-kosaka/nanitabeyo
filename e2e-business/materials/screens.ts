import catalog from "../../catalog/screens.json";
import { BILLING_PATH } from "../support/billing";
import { DAY, KEY, TOKEN, WAIT_TOKEN } from "../support/guestPages";
import { GUEST_ID } from "../support/guests";
import { INVITE_TOKEN } from "../support/org";
import { SCREENS } from "../support/screens";
import { STORE_ID } from "../support/store";
import { answers, app, at, consumerSite, guest, PAY, SHOP, site, store, withSampleHost, type Open } from "./open";

/**
 * 画面キャプチャ資料の一覧。画面を追加・変更した場合は、このファイルだけを変更する。
 *
 * - 章はフロントエンドごと、章の中は利用者が業務を行う順に並べる
 * - app-business/app/routes.ts の全経路と、catalog にある画面は、shots か omitted のどちらかに必ず記載する
 *   （記載が無い画面がある場合は、撮影を開始しない。照合は plan.ts が行う）
 * - 第三者が閲覧してよい画面だけに publicAs を付ける。値は、店舗向け紹介サイトで「利用できます」と掲載している
 *   機能の名称（app-business/app/features/lp/config.ts）か、PUBLIC_PAGE とする。準備中の機能の名称は、照合で失敗する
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
	/** 第三者が閲覧してよい根拠 */
	publicAs?: string;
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
	/** 掲載の漏れを確認する対象の一覧。routes.ts の経路は、記載が無くても全件を照合する */
	catalog?: readonly string[];
	/** 掲載しない画面。ids は catalog の画面、routes は routes.ts の経路で指定する */
	omitted?: readonly {
		title: string;
		ids?: readonly (string | RegExp)[];
		routes?: readonly string[];
		reason: string;
	}[];
};

/** 誰でも開ける、公開中のページとアプリの画面 */
export const PUBLIC_PAGE = "公開中のページ";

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
const NOT_FAKED = "画面に表示する見本の応答が、撮影の仕組みに未登録のため。";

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
						publicAs: PUBLIC_PAGE,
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
						publicAs: "店舗の予約ページ",
					},
					{
						id: "guest-full",
						title: "予約（満席の日）",
						text: "満席の日に、別の日とキャンセル待ちを案内する。",
						open: guest(`/r/${KEY}?date=${DAY}&party=2`, /は満席です/, { booking: "full" }),
						on: phone,
						publicAs: "キャンセル待ち",
					},
				],
			},
			{
				title: "予約の確認と変更",
				shots: [
					{
						id: "guest-pay",
						title: "カードの登録（内容の確認）",
						text: "請求の上限額とキャンセル料を、同意の前に表示する。",
						open: at(PAY, "カードを登録して予約を確定", answers.pay),
						on: phone,
					},
					{
						id: "guest-manage",
						title: "ご予約内容",
						text: "確認の URL から、変更・キャンセル・電話へ進む。",
						open: guest(`/m/${TOKEN}`, "ご予約内容"),
						stage: "来店",
						publicAs: "店舗の予約ページ",
					},
					{
						id: "guest-waitlist",
						title: "キャンセル待ちの空席の連絡",
						text: "確保した席と回答の期限を示し、そのまま予約できる。",
						open: guest(`/m/${WAIT_TOKEN}`, "お席が空きました", { wait: "notified" }),
						on: phone,
						publicAs: "キャンセル待ち",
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
				title: "アカウントと権限",
				shots: [
					{
						id: "login",
						title: "ログイン",
						text: "店舗の担当者が、登録済みのアカウントでログインする。",
						open: site("/login"),
						publicAs: PUBLIC_PAGE,
					},
					{
						id: "invite",
						title: "招待の受け取り",
						text: "招待された方が、役割と担当する店舗を確認して参加する。",
						open: at(`/invite/${INVITE_TOKEN}`, "灯り商店に招待されています", answers.org),
						publicAs: "権限と共用端末",
					},
					{
						id: "choose-store",
						title: "店舗の選択",
						text: "複数の店舗を担当する場合に、操作する店舗を選択する。",
						open: at("/app?all=1", "灯り 梅田", answers.org),
					},
					{
						id: "org-stores",
						title: "会社（店舗一覧）",
						text: "全店舗の本日の予約と、対応が必要な件数を表示する。",
						open: at("/app/org", "312組 1,048名", answers.org),
					},
					{
						id: "org-members",
						title: "会社（メンバー）",
						text: "ログインする担当者と、役割・担当する店舗を一覧で表示する。",
						open: at("/app/org/members", "高瀬 直人", answers.org),
						publicAs: "権限と共用端末",
					},
					{
						id: "org-roles",
						title: "会社（役割）",
						text: "役割ごとに、操作できる範囲を設定する。",
						open: at("/app/org/roles", "予約と台帳", answers.org),
						publicAs: "権限と共用端末",
					},
					{
						id: "org-groups",
						title: "会社（店舗グループ）",
						text: "地域・業態ごとに店舗をまとめ、担当者の範囲を設定する。",
						open: at("/app/org/groups", "焼鳥と土鍋の店", answers.org),
					},
					{
						id: "org-security",
						title: "会社（セキュリティ）",
						text: "二段階認証の必須化と、メンバーの設定の状況を管理する。",
						open: at("/app/org/security", /未設定の方が/, answers.org),
					},
					{
						id: "org-audit",
						title: "会社（操作履歴）",
						text: "担当者・日時・操作の内容の記録を検索する。",
						open: at("/app/org/audit", "権限がなく、実行されませんでした", answers.org),
						publicAs: "操作履歴",
					},
				],
			},
			{
				title: "店舗の登録と店舗ページ",
				shots: [
					{
						id: "start",
						title: "公開の確認",
						text: "必要な設定の完了を確認し、店舗ページとネット予約を公開する。",
						open: at(`/app/start?store=${STORE_ID}`, "公開する", answers.setup),
						stage: "店舗とメニューの登録",
					},
					{
						id: "verify",
						title: "店舗の本人確認",
						text: "店舗の運営者であることを確認した結果を表示する。",
						open: at(`${SHOP}/verify`, "本人確認は完了しています", answers.setup),
					},
					{
						id: "page",
						title: "店舗ページ",
						text: "公開の状態と、未登録の項目を表示する。",
						open: at(`${SHOP}/page`, "申請状況", answers.setup),
						publicAs: "店舗ページ",
					},
					{
						id: "page-basic",
						title: "基本情報",
						text: "店名・電話番号・紹介文・設備を編集する。",
						open: at(`${SHOP}/page/basic`, "連絡先", answers.setup),
						publicAs: "店舗ページ",
					},
					{
						id: "page-hours",
						title: "営業時間",
						text: "曜日ごとの営業時間と、ネット予約の受付時間を設定する。",
						open: at(`${SHOP}/page/hours`, "11:30", answers.setup),
						publicAs: "店舗ページ",
					},
					{
						id: "page-calendar",
						title: "休業日と特別営業",
						text: "臨時休業と、通常と異なる営業時間を登録する。",
						open: at(`${SHOP}/page/calendar`, "年末年始", answers.setup),
						publicAs: "店舗ページ",
					},
					fromStore("photos", "写真", "外観・内観・料理の写真を登録し、表示の順序を設定する。", {
						publicAs: "店舗ページ",
					}),
					fromStore("videos", "動画・投稿", "SNS の投稿とお客様の投稿を、店舗ページに掲載する。"),
					fromStore("news", "お知らせ", "季節の料理や臨時休業を、期間を指定して掲載する。"),
					fromStore("voices", "口コミ", "口コミを確認し、店舗から返信する。"),
					{
						id: "links",
						title: "URL と QR コード",
						text: "設置する場所ごとに URL を分け、予約経路を集計する。",
						open: withSampleHost(at(`${SHOP}/links`, "レジ横の QR", answers.setup)),
						publicAs: "店舗の予約ページ",
					},
				],
			},
			{
				title: "メニュー",
				shots: [
					fromStore("menus", "料理の一覧", "料理の価格・公開状態・売り切れを、見出しごとに一覧で表示する。", {
						open: at(`${SHOP}/menus`, "寄せ鍋", answers.dishes),
						publicAs: "店舗ページ",
					}),
					fromStore("dish-new", "料理の登録", "写真・料理名・種類・価格を入力し、料理を 1 品ずつ登録する。"),
					fromStore("dish", "料理の編集", "写真・価格・アレルギー・公開の期間を変更し、お客様の投稿を確認する。", {
						stage: "店舗とメニューの登録",
						publicAs: "店舗ページ",
					}),
					fromStore("menu-import", "料理の一括登録", "メニュー表の写真・表計算ファイルから、料理名と価格を読み取る。"),
					fromStore("courses", "コース", "予約時に選択できるコースの内容・価格・受付条件を設定する。", {
						publicAs: "店舗ページ",
					}),
				],
			},
			{
				title: "予約の受付の設定",
				shots: [
					{
						id: "settings",
						title: "設定の一覧",
						text: "予約の受付・卓・通知・連携の設定を一覧で表示する。",
						open: at(`${SHOP}/settings`, "受ける人数・締切・滞在時間・確定方法", answers.setup),
					},
					{
						id: "settings-reception",
						title: "ネット予約の条件",
						text: "受付の人数・締切・滞在時間・確定方法を設定する。",
						open: at(`${SHOP}/settings/reception`, "予約の確定", answers.setup),
						publicAs: "店舗の予約ページ",
					},
					{
						id: "settings-floor",
						title: "卓とフロア",
						text: "卓の人数・種類・配置と、連結できる卓を設定する。",
						open: at(`${SHOP}/settings/floor`, "窓ぎわのテーブル 1 番", answers.setup),
						publicAs: "4つの表示",
					},
					{
						id: "settings-staff",
						title: "スタッフと端末（スタッフ）",
						text: "予約の担当者と、端末で使用する暗証番号を登録する。",
						open: at(`${SHOP}/settings/staff`, "暗証番号がロック中", answers.org),
						publicAs: "権限と共用端末",
					},
					{
						id: "settings-devices",
						title: "スタッフと端末（店舗の端末）",
						text: "店舗に置く共用の端末と、操作できる範囲を登録する。",
						open: at(`${SHOP}/settings/staff?tab=devices`, "未送信の操作 4件", answers.org),
						publicAs: "権限と共用端末",
					},
					{
						id: "settings-messages",
						title: "お客様への通知文",
						text: "予約の確定・変更・前日の確認の文面と、送信の方法を設定する。",
						open: withSampleHost(at(`${SHOP}/settings/messages`, "編集済み", answers.guests)),
					},
					{
						id: "settings-notifications",
						title: "店舗への通知",
						text: "予約の受信とキャンセルの通知先と、通知の種類を設定する。",
						open: at(`${SHOP}/settings/notifications`, "hall@example.com", answers.org),
					},
					{
						id: "settings-payments",
						title: "決済・キャンセル規定",
						text: "カードの登録を求める条件と、キャンセル料を設定する。",
						open: at(`${SHOP}/settings/payments`, "席のみの予約", answers.payments),
					},
					{
						id: "settings-integrations",
						title: "連携",
						text: "外部の予約サービスとの接続の状態を表示する。",
						open: at(`${SHOP}/settings/integrations`, "グルメサイトと通信できません", answers.guests),
					},
					fromStore("settings-ai", "AI サービスとの接続", "接続中の AI サービスと、許可した操作の範囲を表示する。"),
					fromStore("settings-voice", "電話の応対の設定", "自動の応対の有無、確定の方法、案内の内容を設定する。"),
				],
			},
			{
				title: "予約の受付",
				shots: [
					fromStore("home", "ホーム", "本日の予約と、対応が必要な予約を表示する。"),
					{
						id: "inbox",
						title: "受付管理",
						text: "承認が必要な予約と、お客様からの連絡を期限の順に処理する。",
						open: at(`${SHOP}/inbox`, "承認待ちの予約", answers.guests),
					},
					fromStore("calls", "通話", "自動で応対した通話を、結果ごとに一覧で表示する。"),
					fromStore("call", "通話の詳細", "会話の内容と、登録した予約を表示する。"),
					fromStore("calls-try", "電話応対のテスト", "音声または文字で会話し、台帳への登録を確認する。"),
					fromStore(
						"reservation-new",
						"予約の登録",
						"人数・日時・お客様の情報を入力し、配席の結果を確認して登録する。",
						{ stage: "予約の受付", publicAs: "予約の登録・変更・取消" },
					),
					fromStore("availability", "空席・受付停止", "時間帯ごとの空席を確認し、ネット予約の受付を停止する。", {
						publicAs: "店舗の予約ページ",
					}),
					fromStore("waitlist", "順番待ち", "店頭で待つお客様と、案内の見込みの時刻を管理する。"),
					fromStore("waitlist-cancellation", "キャンセル待ち", "満席の時間帯の空席を待つお客様を管理する。", {
						publicAs: "キャンセル待ち",
					}),
				],
			},
			{
				title: "予約台帳と当日の運用",
				shots: [
					fromStore("ledger-list", "予約台帳（リスト）", "予約を時刻の順に表示し、着席と退店を記録する。", {
						publicAs: "4つの表示",
					}),
					fromStore(
						"timeline",
						"予約台帳（タイムライン）",
						"卓ごとの予約を時間軸で表示し、ドラッグして卓と時刻を変更する。",
						{ stage: "台帳と配席", publicAs: "4つの表示" },
					),
					fromStore("floor", "予約台帳（フロア）", "卓の配置図で、着席中・空席・次の予約を表示する。", {
						stage: "台帳と配席",
						publicAs: "4つの表示",
					}),
					fromStore("calendar", "予約台帳（カレンダー）", "日ごとの組数・人数と、残りの卓を表示する。", {
						publicAs: "4つの表示",
					}),
					fromStore("seating", "配席の確認", "自動配席の案を確認し、配席を確定する。", {
						publicAs: "席の自動割り当て",
					}),
					fromStore("reservation", "予約の詳細", "着席・会計・退店を記録し、日時・卓・要望を変更する。", {
						stage: "来店",
						publicAs: "予約の登録・変更・取消",
					}),
					fromStore("notes", "連絡事項", "スタッフへ共有する当日の連絡を登録し、確認の状況を記録する。"),
					fromStore("print", "予約一覧の印刷", "受付・厨房・ホールの用途別に、予約の一覧を印刷する。"),
				],
			},
			{
				title: "顧客",
				shots: [
					{
						id: "guests",
						title: "顧客",
						text: "来店回数・アレルギー・タグで、顧客を検索する。",
						open: at(`${SHOP}/guests`, "清水 由美", answers.guests),
						stage: "来店",
						publicAs: "顧客情報",
					},
					{
						id: "guest",
						title: "お客様の詳細",
						text: "来店の履歴、注意事項、連絡先を表示する。",
						open: at(`${SHOP}/guests/${GUEST_ID}`, "同じ方の可能性がある顧客", answers.guests),
						publicAs: "顧客情報",
					},
				],
			},
			{
				title: "分析と集客",
				shots: [
					fromStore("analytics-week", "週間レポート", "1 週間の来店人数と、今後の予約を表示する。", {
						stage: "分析",
						publicAs: "予約と来店の分析",
					}),
					fromStore("analytics-reservations", "予約の分析", "予約経路とキャンセルの推移を表示する。", {
						publicAs: "予約と来店の分析",
					}),
					fromStore("analytics-discovery", "掲載実績", "店舗ページの表示から予約までの実績を表示する。", {
						open: store("analytics-discovery", "だし巻き卵"),
					}),
					fromStore("day-report", "日報", "営業日ごとの来店人数・お断り・連絡事項と、翌営業日の予約を表示する。"),
					fromStore("exports", "データのダウンロード", "予約・顧客・料理のデータを、期間を指定してダウンロードする。"),
					fromStore("ads", "投稿の募集", "料理の写真と動画の投稿を募集し、募集ごとの状態を表示する。"),
					fromStore("ad-new", "投稿の募集の作成", "期間・予算・紹介を希望する料理を指定して、募集を作成する。"),
					fromStore("ad", "投稿の募集の詳細", "募集の成果と、参加した投稿を表示する。"),
					fromStore("coupons", "クーポン", "店舗ページと予約ページに表示するクーポンを作成する。", {
						open: store("coupons", "だし巻き卵1皿無料"),
						stage: "集客",
						publicAs: "クーポン",
					}),
				],
			},
			{
				title: "契約と個人の設定",
				shots: [
					{
						id: "org-profile",
						title: "会社の情報",
						text: "請求書の発行に使用する会社の情報を登録する。",
						open: at("/app/org/profile", "店舗向け利用規約", answers.org),
					},
					{
						id: "org-billing",
						title: "契約と請求",
						text: "次回の請求の見込みと、契約の内容を表示する。金額は試験用の値である。",
						open: at(BILLING_PATH, "次回の請求（見込み）", answers.billing),
					},
					{
						id: "org-payouts",
						title: "受取口座と入金",
						text: "カード決済の受取口座と、入金の予定を表示する。",
						open: at("/app/org/payouts", "カード決済を利用できます", answers.payments),
					},
					{
						id: "org-leave",
						title: "休止・解約",
						text: "店舗の一時的な休止と、契約の解約を手続きする。",
						open: at("/app/org/leave", "今後の予約が 128件あります", answers.org),
					},
					{
						id: "me-notifications",
						title: "通知",
						text: "アカウントと会社に関する通知を表示する。",
						open: at("/app/notifications", "端末からログインがありました", answers.org),
					},
					{
						id: "me",
						title: "個人設定",
						text: "ログイン・二段階認証・画面の明るさ・言語を設定する。",
						open: at("/app/me", "不明な端末", answers.org),
					},
					{
						id: "help",
						title: "ヘルプ",
						text: "よくある質問を表示し、運営への問い合わせを受け付ける。",
						open: at("/app/help", /日報の印刷で/, answers.org),
					},
				],
			},
		],
		catalog: SCREENS.map((screen) => screen.name),
		omitted: [
			{
				title: "店舗情報の修正依頼、クーポンの利用の記録",
				ids: ["voice-reports", "coupon-uses"],
				reason: "「口コミ」「クーポン」の画面の中の別の表示のため。",
			},
			{
				title: "レジの設定、データの取り込み",
				routes: ["/app/:storeId/settings/pos", "/app/:storeId/settings/import"],
				reason: NOT_FAKED,
			},
			{
				title: "AI サービスからの接続の確認",
				routes: ["/app/ai-connect"],
				reason: "AI サービスの画面から移動した場合だけに表示されるため。",
			},
			{
				title: "パスワードの再設定、ログインの処理中の表示",
				routes: ["/account/password", "/auth/callback"],
				reason: "メールのリンク、または外部のログインの画面から戻った場合だけに表示されるため。",
			},
			{
				title: "ページが見つからない場合の表示（2 種）、開発用の部品の一覧",
				routes: ["/404", "/*", "/dev/ui"],
				reason: "業務で使用しない画面のため。",
			},
		],
	},
	{
		key: "ops",
		name: "運営管理画面",
		color: "#5B4B8A",
		tint: "#F0EDF7",
		users: "なに食べよの運営の担当者",
		lead: "店舗の審査、店舗からのお問い合わせ、利用料の請求を処理する。",
		groups: [
			{
				title: "審査とサポート",
				shots: [
					{
						id: "ops-verifications",
						title: "本人確認の審査",
						text: "書類と登録の情報を照合し、承認または差し戻しを行う。",
						open: at("/ops", "書類を開く", answers.review),
					},
					{
						id: "ops-reviews",
						title: "店舗の申請の審査",
						text: "店舗の登録と、店名・住所の変更の申請を審査する。",
						open: at("/ops/reviews", "申請した会社", answers.review),
					},
					{
						id: "ops-support",
						title: "お問い合わせ",
						text: "店舗からの問い合わせを、返信の状況ごとに一覧で表示する。",
						open: at("/ops/support", /日報の印刷で/, answers.support),
					},
					{
						id: "ops-billing",
						title: "利用料",
						text: "対応が必要な請求と、店舗ごとの契約を表示する。金額は試験用の値である。",
						open: at("/ops/billing", /./, answers.opsBilling),
					},
				],
			},
		],
		omitted: [
			{
				title: "導入の申込み、投稿の募集の審査（一覧・詳細）、店舗へのお知らせ、掲載内容の審査、共有中の店舗の確認",
				routes: [
					"/ops/leads",
					"/ops/ads",
					"/ops/ads/:campaignId",
					"/ops/announcements",
					"/ops/contents",
					"/ops/shared",
				],
				reason: NOT_FAKED,
			},
		],
	},
	{
		key: "embed",
		name: "POS の画面の中での表示",
		color: "#0F766E",
		tint: "#E6F4F2",
		users: "POS を操作する店舗のスタッフ",
		lead: "POS の画面から移動せずに、予約台帳を表示して操作する。",
		groups: [],
		omitted: [
			{
				title: "接続の開始、予約台帳、予約の登録、予約の詳細、お客様の詳細",
				routes: [
					"/embed/c/:connectionId",
					"/embed/ledger",
					"/embed/reservations/new",
					"/embed/reservations/:reservationId",
					"/embed/guests/:guestId",
				],
				reason: "POS から 1 回だけ使用できる接続の情報を受け取って表示する画面であり、その見本の応答が未登録のため。",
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
						publicAs: PUBLIC_PAGE,
					},
					{
						id: "site-features",
						title: "機能と提供状況",
						text: "利用できる機能と、準備中の機能を表示する。",
						open: site("/features"),
						publicAs: PUBLIC_PAGE,
					},
					{
						id: "site-flow",
						title: "導入の流れ",
						text: "申込みからネット予約の公開までの手順を説明する。",
						open: site("/flow"),
						publicAs: PUBLIC_PAGE,
					},
					{
						id: "site-demo",
						title: "見本の台帳",
						text: "ログインをせずに、架空の店舗の予約台帳を操作する。",
						open: site("/demo"),
						publicAs: PUBLIC_PAGE,
					},
				],
			},
		],
		omitted: [
			{ title: "料金", routes: ["/pricing"], reason: "料金を準備中と表示する版のため。" },
			{
				title: "利用規約、プライバシーポリシー、特定商取引法に基づく表記",
				routes: ["/terms", "/privacy", "/tokushoho"],
				reason: "文章だけのページのため。",
			},
			{
				title: "検索エンジン向けのファイル",
				routes: ["/robots.txt", "/sitemap.xml"],
				reason: "利用者が閲覧する画面ではないため。",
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
						publicAs: PUBLIC_PAGE,
					},
				],
			},
		],
	},
];
