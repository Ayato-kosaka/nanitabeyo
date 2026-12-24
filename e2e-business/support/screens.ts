import type { LedgerKind } from "./store";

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
const FORBIDDEN = /この画面は、いまの役割では使えません/;
const OFFLINE = /インターネットにつながっていません/;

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
];
