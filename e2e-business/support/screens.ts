import { idOf } from "./dishes";
import { ADS_FEATURE } from "@shared/domain/ads/feature";
import { VOICE_FEATURE } from "@shared/domain/voice/feature";
import { ledgerOf, type LedgerKind } from "./store";
import { CALL_ID } from "./voice";

/**
 * 画面ごとの 6 つの状態。画面を作ったら、ここに 1 つ足す。足すと次が全部付いてくる:
 * 3 つの大きさで開いて、文が出ているか・押す所の大きさ・はみ出し・読み上げを確かめ、`shots` で画像になる。
 *
 * see に書く文は «その状態だと店の人に伝わる 1 文»。書けないなら、その状態の画面がまだ無い。
 */
export type ScreenState = LedgerKind | "error" | "forbidden" | "offline";
export type Screen = {
	/** 画像の名前になる */
	name: string;
	/** /app/:storeId から先 */
	path: string;
	see: Partial<Record<ScreenState, RegExp>>;
	/** 無い物を開いたときの 404 など、画面が受け止めている失敗。ブラウザ自身が記録に出すので、ここに書いた物だけ許す */
	allows?: RegExp;
	/** 許可した利用者にだけ開く機能の画面 */
	features?: readonly string[];
};

const ERROR = /システムの障害/;
const FORBIDDEN = /現在の役割では、この画面を利用できません/;
const OFFLINE = /インターネットに接続されていません/;

/** 予約の詳細は、中身の決まった 1 件で見る。アレルギー・お祝い・要望・長い名前がそろっている */
const DETAILED = Object.values(ledgerOf("many").reservations).find((row) => row.guestName?.startsWith("清水 由美"))!;

export const SCREENS: readonly Screen[] = [
	{
		name: "timeline",
		path: "/ledger",
		see: {
			no_tables: /卓/,
			empty: /日（.）の予約はありません/,
			one: /1組/,
			many: /\d{2}組/,
			error: ERROR,
			forbidden: FORBIDDEN,
			offline: OFFLINE,
		},
	},
	{
		name: "settings-ai",
		path: "/settings/ai",
		see: {
			empty: /接続中の AI サービスはありません/,
			one: /Claude/,
			many: /ChatGPT/,
			error: ERROR,
			forbidden: FORBIDDEN,
			offline: OFFLINE,
		},
	},
	{
		name: "menus",
		path: "/menus",
		see: {
			empty: /登録している料理はありません/,
			one: /刺身の盛り合わせ/,
			many: /^262品/,
			error: ERROR,
			forbidden: FORBIDDEN,
			offline: OFFLINE,
		},
	},
	{
		name: "dish-new",
		path: "/menus/new",
		see: {
			many: /説明・アレルギー・持ち帰りなど/,
			error: ERROR,
			forbidden: /料理を編集する権限がありません|権限/,
			offline: OFFLINE,
		},
	},
	{
		// 一覧の 2 番目の料理は、長い名称
		name: "dish",
		path: `/menus/${idOf(1001)}`,
		see: {
			empty: /この料理は見つかりません/,
			many: /^この料理の投稿/,
			error: ERROR,
			forbidden: FORBIDDEN,
			offline: OFFLINE,
		},
	},
	{
		name: "courses",
		path: "/courses",
		see: {
			empty: /コースはありません/,
			one: /受付中/,
			many: /受付停止中/,
			error: ERROR,
			forbidden: FORBIDDEN,
			offline: OFFLINE,
		},
	},
	{
		name: "photos",
		path: "/photos",
		see: {
			empty: /写真はまだありません/,
			one: /メイン写真/,
			many: /すべて 40/,
			error: ERROR,
			forbidden: FORBIDDEN,
			offline: OFFLINE,
		},
	},
	{
		name: "menu-import",
		path: "/menus/import",
		see: {
			empty: /写真・ファイルを選択する/,
			one: /写真・ファイルを選択する/,
			many: /写真・ファイルを選択する/,
			error: ERROR,
			forbidden: FORBIDDEN,
			offline: OFFLINE,
		},
	},
	{
		name: "videos",
		path: "/videos",
		see: {
			empty: /追加した投稿はありません/,
			one: /お客様に表示中の投稿/,
			many: /お客様に表示していない投稿/,
			error: ERROR,
			forbidden: FORBIDDEN,
			offline: OFFLINE,
		},
	},
	{
		name: "news",
		path: "/news",
		see: {
			empty: /お知らせはありません/,
			one: /掲載中/,
			many: /掲載終了/,
			error: ERROR,
			forbidden: FORBIDDEN,
			offline: OFFLINE,
		},
	},
	{
		name: "voices",
		path: "/voices",
		see: {
			empty: /口コミと投稿はありません/,
			one: /店舗からの返信/,
			many: /通報済み/,
			error: ERROR,
			forbidden: FORBIDDEN,
			offline: OFFLINE,
		},
	},
	{
		name: "voice-reports",
		path: "/voices?tab=reports",
		see: {
			empty: /修正依頼はありません/,
			one: /営業時間の誤り/,
			many: /回答済み/,
			error: ERROR,
			forbidden: FORBIDDEN,
			offline: OFFLINE,
		},
	},
	{
		name: "home",
		path: "",
		see: {
			no_tables: /卓名と定員を登録すると、予約を登録できます/,
			empty: /日（.）の予約はありません/,
			one: /来店予定/,
			many: /注意が必要な予約/,
			error: ERROR,
			forbidden: FORBIDDEN,
			offline: OFFLINE,
		},
	},
	{
		name: "ledger-list",
		path: "/ledger/list",
		see: {
			empty: /日（.）の予約はありません/,
			one: /1組/,
			many: /来店前・着席中/,
			error: ERROR,
			forbidden: FORBIDDEN,
			offline: OFFLINE,
		},
	},
	{
		name: "floor",
		path: "/ledger/floor",
		see: {
			no_tables: /卓が登録されていません/,
			empty: /^空席$/,
			many: /^残り\d+分$/,
			error: ERROR,
			forbidden: FORBIDDEN,
		},
	},
	{
		name: "calendar",
		path: "/ledger/calendar",
		see: { empty: /2026年/, many: /残り|満席/, error: ERROR, forbidden: FORBIDDEN },
	},
	{
		name: "reservation-new",
		path: "/reservations/new",
		see: {
			no_tables: /卓が登録されていません/,
			empty: /に配席します/,
			many: /に配席します|満席|空席/,
			forbidden: FORBIDDEN,
			offline: OFFLINE,
		},
	},
	{
		name: "reservation",
		path: `/reservations/${DETAILED.id}`,
		allows: /404 \(Not Found\)/,
		see: {
			empty: /該当する予約はありません/,
			many: /変更履歴/,
			error: ERROR,
			forbidden: FORBIDDEN,
			offline: OFFLINE,
		},
	},
	{
		name: "seating",
		path: "/seating",
		see: {
			empty: /日（.）の予約はありません/,
			one: /配席は未確認です/,
			many: /変更点/,
			error: ERROR,
			forbidden: FORBIDDEN,
			offline: /オフラインの場合は、配席を確定できません。接続が回復してから操作してください。/,
		},
	},
	{
		name: "waitlist",
		path: "/waitlist?tab=walk_in",
		see: {
			empty: /店頭の順番待ちはありません/,
			many: /ごろ案内できる見込みです/,
			error: ERROR,
			forbidden: FORBIDDEN,
			offline: OFFLINE,
		},
	},
	{
		name: "waitlist-cancellation",
		path: "/waitlist?tab=cancellation",
		see: { empty: /キャンセル待ちはありません/, many: /希望の時間帯|に空席があります/ },
	},
	{
		name: "notes",
		path: "/notes",
		see: {
			empty: /この日の連絡事項はありません/,
			one: /確認済み 1名/,
			many: /12\/27（日）まで表示/,
			error: ERROR,
			forbidden: FORBIDDEN,
			offline: OFFLINE,
		},
	},
	{
		name: "availability",
		path: "/availability",
		see: {
			no_tables: /対象の卓なし/,
			empty: /停止する時間帯は設定されていません/,
			many: /席の移動で可|満席/,
			error: ERROR,
			forbidden: FORBIDDEN,
			offline: OFFLINE,
		},
	},
	{
		name: "print",
		path: "/print",
		see: {
			empty: /追記欄（印刷後に受け付けた/,
			many: /予約一覧（受付用）/,
			error: ERROR,
			forbidden: FORBIDDEN,
			offline: OFFLINE,
		},
	},
	{
		name: "calls",
		path: "/calls",
		features: [VOICE_FEATURE],
		see: {
			empty: /通話の記録はありません/,
			one: /予約を登録/,
			many: /営業の電話/,
			error: ERROR,
			forbidden: FORBIDDEN,
			offline: OFFLINE,
		},
	},
	{
		name: "call",
		path: `/calls/${CALL_ID}`,
		features: [VOICE_FEATURE],
		allows: /404 \(Not Found\)/,
		see: { empty: /この通話は見つかりません/, many: /予約を登録しました/, error: ERROR, forbidden: FORBIDDEN },
	},
	{
		name: "calls-try",
		path: "/calls/try",
		features: [VOICE_FEATURE],
		see: {
			empty: /予約は登録されません/,
			many: /この店舗の台帳に実際に登録されます/,
			error: ERROR,
			forbidden: FORBIDDEN,
			offline: OFFLINE,
		},
	},
	{
		name: "settings-voice",
		path: "/settings/voice",
		features: [VOICE_FEATURE],
		see: {
			empty: /店舗ページに登録がありません/,
			many: /駐車場/,
			error: ERROR,
			forbidden: FORBIDDEN,
			offline: OFFLINE,
		},
	},
	{
		name: "analytics-week",
		path: "/analytics",
		see: {
			empty: /この期間の来店記録はありません/,
			one: /前週との比較は/,
			many: /平均より\d+名少ない/,
			error: ERROR,
			forbidden: FORBIDDEN,
			offline: OFFLINE,
		},
	},
	{
		name: "analytics-discovery",
		path: "/analytics/discovery",
		see: {
			empty: /店舗ページと連携されていません/,
			one: /表示回数/,
			many: /5人未満/,
			error: ERROR,
			forbidden: FORBIDDEN,
			offline: OFFLINE,
		},
	},
	{
		name: "analytics-reservations",
		path: "/analytics/reservations",
		see: {
			empty: /この条件の予約と来店はありません/,
			one: /1組/,
			many: /人数に合う席がない/,
			error: ERROR,
			forbidden: FORBIDDEN,
			offline: OFFLINE,
		},
	},
	{
		name: "day-report",
		path: "/reports/day",
		see: {
			empty: /この日の来店記録はありません/,
			one: /19時/,
			many: /5名以上の予約/,
			error: ERROR,
			forbidden: FORBIDDEN,
			offline: OFFLINE,
		},
	},
	{
		name: "exports",
		path: "/exports",
		see: {
			empty: /ダウンロードの履歴はありません/,
			one: /月次の集計のため/,
			many: /退会した担当者/,
			error: ERROR,
			forbidden: FORBIDDEN,
			offline: OFFLINE,
		},
	},
	{
		name: "ads",
		path: "/ads",
		features: [ADS_FEATURE],
		see: {
			empty: /募集はありません/,
			one: /下書き/,
			many: /支払い待ち/,
			error: ERROR,
			forbidden: FORBIDDEN,
			offline: OFFLINE,
		},
	},
	{
		name: "ad-new",
		path: "/ads/new",
		features: [ADS_FEATURE],
		see: {
			empty: /公開中の料理がありません/,
			one: /季節の一品 1/,
			many: /周辺 12店舗の広告原資の中央値/,
			error: ERROR,
			forbidden: FORBIDDEN,
			offline: OFFLINE,
		},
	},
	{
		name: "ad",
		path: "/ads/00000000-0000-4000-8000-000000000741",
		features: [ADS_FEATURE],
		see: {
			empty: /審査へ提出してください/,
			one: /参加した投稿はありません/,
			many: /来店1件あたりの費用/,
			error: ERROR,
			forbidden: FORBIDDEN,
			offline: OFFLINE,
		},
	},
	{
		name: "coupons",
		path: "/coupons",
		see: {
			empty: /クーポンはありません/,
			one: /クーポンはお客様に表示されていません/,
			many: /利用済み 1,310組/,
			error: ERROR,
			forbidden: FORBIDDEN,
			offline: OFFLINE,
		},
	},
	{
		name: "coupon-uses",
		path: "/coupons?tab=uses",
		see: {
			// クーポンが 0 件のときは、タブを出さずに作成の案内を出す
			empty: /クーポンはありません/,
			one: /クーポンの利用はありません/,
			many: /会計額の条件を満たしたか確認してください/,
			error: ERROR,
			forbidden: FORBIDDEN,
			offline: OFFLINE,
		},
	},
];
