import { MENU_ID } from "./shop";
import { ledgerOf, type LedgerKind } from "./store";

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
};

const ERROR = /システム側の問題です/;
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
			empty: /まだ/,
			one: /1組/,
			many: /\d{2}組/,
			error: ERROR,
			forbidden: FORBIDDEN,
			offline: OFFLINE,
		},
	},
	{
		name: "menus",
		path: "/menus",
		see: {
			empty: /まだメニューがありません/,
			one: /お客さんに出しています/,
			many: /売り切れ 1/,
			error: ERROR,
			forbidden: FORBIDDEN,
			offline: OFFLINE,
		},
	},
	{
		name: "menu",
		path: `/menus/${MENU_ID}`,
		see: {
			empty: /まだ品がありません/,
			one: /1品/,
			many: /10品/,
			error: ERROR,
			forbidden: FORBIDDEN,
			offline: OFFLINE,
		},
	},
	{
		name: "courses",
		path: "/courses",
		see: {
			empty: /まだコースがありません/,
			one: /受け付けています/,
			many: /止めています/,
			error: ERROR,
			forbidden: FORBIDDEN,
			offline: OFFLINE,
		},
	},
	{
		name: "photos",
		path: "/photos",
		see: {
			empty: /まだ写真がありません/,
			one: /いちばん上の 1 枚/,
			many: /すべて 40/,
			error: ERROR,
			forbidden: FORBIDDEN,
			offline: OFFLINE,
		},
	},
	{
		name: "home",
		path: "",
		see: {
			no_tables: /卓を登録すると、予約を受けられます/,
			empty: /この日の予約はまだありません/,
			one: /これから来る組/,
			many: /気をつけるお客様/,
			error: ERROR,
			forbidden: FORBIDDEN,
			offline: OFFLINE,
		},
	},
	{
		name: "ledger-list",
		path: "/ledger/list",
		see: { empty: /まだ/, one: /1組/, many: /これから・来店中/, error: ERROR, forbidden: FORBIDDEN, offline: OFFLINE },
	},
	{
		name: "floor",
		path: "/ledger/floor",
		see: { no_tables: /卓がまだありません/, empty: /空き/, many: /使用中/, error: ERROR, forbidden: FORBIDDEN },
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
			no_tables: /予約を入れる/,
			empty: /に入ります/,
			many: /に入ります|満席|空き/,
			forbidden: FORBIDDEN,
			offline: OFFLINE,
		},
	},
	{
		name: "reservation",
		path: `/reservations/${DETAILED.id}`,
		see: {
			empty: /この予約はもうありません/,
			many: /変更の記録/,
			error: ERROR,
			forbidden: FORBIDDEN,
			offline: OFFLINE,
		},
	},
	{
		name: "seating",
		path: "/seating",
		see: {
			empty: /この日の予約はまだありません/,
			one: /まだ 1 度も確かめていません/,
			many: /変わった所/,
			error: ERROR,
			forbidden: FORBIDDEN,
			offline: /つながっていない間は締められません/,
		},
	},
];
