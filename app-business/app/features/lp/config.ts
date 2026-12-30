/**
 * #2194 店舗向けサイトの公開範囲と、機能の提供状況。ページの文はここから出す。
 *
 * 【設計】提供状況を 1 か所にまとめる。ページごとに書くと、準備中の機能を «使える» と書いた文が残る。
 * live は実際に動作を確認したものだけ。模擬の相手で動いているもの（電話・連携・決済）は planned にする。
 */
export type FeatureStatus = "live" | "planned";
export const STATUS_LABEL: Record<FeatureStatus, string> = { live: "利用できます", planned: "準備中" };

export type LpFeature = { name: string; description: string; status: FeatureStatus };
export type LpFeatureGroup = { id: string; title: string; features: readonly LpFeature[] };

export const FEATURE_GROUPS: readonly LpFeatureGroup[] = [
	{
		id: "ledger",
		title: "予約台帳",
		features: [
			{
				name: "予約の登録・変更・取消",
				description: "日付・人数・時刻を選択すると、予約を受けられるかどうかを表示します。",
				status: "live",
			},
			{
				name: "4つの表示",
				description: "タイムライン、リスト、フロア図、カレンダーを切り替えて確認できます。",
				status: "live",
			},
			{
				name: "席の自動割り当て",
				description: "予約が入るたびに空いている卓を割り当て、必要な場合は確定前の席を変更します。",
				status: "live",
			},
			{
				name: "席の固定と、変更の取り消し",
				description: "変更しない予約の席を固定できます。席の変更は履歴に残り、元に戻せます。",
				status: "live",
			},
			{
				name: "オフラインでの登録",
				description: "通信が切れている間も予約を登録できます。接続が戻ると、自動で送信します。",
				status: "live",
			},
			{
				name: "予約データの取り込み",
				description: "使用中の台帳から書き出したファイルを読み込みます。",
				status: "planned",
			},
		],
	},
	{
		id: "booking",
		title: "予約の受付",
		features: [
			{
				name: "店舗の予約ページ",
				description: "日本語・英語・中国語（簡体字・繁体字）・韓国語で、お客様の予約を受け付けます。",
				status: "live",
			},
			{
				name: "「なに食べよ」アプリからの予約",
				description: "アプリの店舗ページで受けた予約が、台帳に登録されます。",
				status: "live",
			},
			{
				name: "キャンセル待ち",
				description: "満席の時間帯に、お客様からキャンセル待ちの申込みを受け付けます。",
				status: "live",
			},
			{
				name: "グルメサイトとの連携",
				description: "グルメサイトで受けた予約を、台帳に反映します。",
				status: "planned",
			},
			{
				name: "電話の自動応対",
				description: "電話での予約に自動音声で応対します。店舗の電話番号には、まだ接続できません。",
				status: "planned",
			},
		],
	},
	{
		id: "guests",
		title: "お客様と店舗の情報",
		features: [
			{
				name: "顧客情報",
				description: "来店履歴、アレルギー、好み、申し送りを、予約と一緒に確認できます。",
				status: "live",
			},
			{
				name: "店舗ページ",
				description: "営業時間、料理の写真と価格、コースを登録し、「なに食べよ」アプリに掲載します。",
				status: "live",
			},
			{
				name: "クーポン",
				description: "予約時に利用できるクーポンを作成し、利用件数を確認できます。",
				status: "live",
			},
			{
				name: "予約と来店の分析",
				description: "予約、来店、取消の件数を、週ごと・受付経路ごとに確認できます。",
				status: "live",
			},
		],
	},
	{
		id: "admin",
		title: "管理",
		features: [
			{
				name: "権限と共用端末",
				description: "役割ごとに操作の範囲を設定できます。共用端末では、暗証番号で担当者を切り替えます。",
				status: "live",
			},
			{
				name: "操作履歴",
				description: "予約や設定を、いつ、だれが変更したかを確認できます。",
				status: "live",
			},
			{
				name: "事前決済とキャンセル料",
				description: "予約時の決済と、キャンセル料の請求に対応します。",
				status: "planned",
			},
			{
				name: "レジとの連携",
				description: "来店と会計の状況を、レジと台帳の間で共有します。",
				status: "planned",
			},
		],
	},
];
export const PLANNED_FEATURES = FEATURE_GROUPS.flatMap((group) => group.features).filter(
	(feature) => feature.status === "planned",
);

/** false の間は、料金のページに金額と条件を出さず、ほかのページからの入口も出さない */
export const PRICING: { isVisible: boolean; rows: readonly { name: string; price: string; note: string }[] } = {
	isVisible: false,
	rows: [],
};

/**
 * 利用規約と特定商取引法に基づく表記。弁護士の確認と、事業者の情報の記入が終わるまで false のままにする。
 * false の間、公開用のビルドには下書きを含めない（legal.server.ts）。
 */
export const LEGAL = { isPublished: false };

export const DEMO_PATH = "/demo";
export const FULL_DEMO_PATH = "/app/demo/ledger";
export const APPLY_PATH = "/#join";
