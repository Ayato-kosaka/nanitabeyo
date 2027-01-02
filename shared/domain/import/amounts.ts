/**
 * #2194 取り込みの人数・回数・値段・はい/いいえ・並び。
 *
 * 【設計】値段の税込 / 税抜は、書いてあれば読む。書いていなければ «分からない» のまま返し、
 * ファイル全体で 1 回だけ店に選んでもらう。行ごとに当てると、同じ表の中で税の扱いがずれる。
 */
import { cutText } from "../storableText";
import type { NoteCode } from "./notes";
import {
	collapseSpaces,
	hasUnreadNumeral,
	isBlankWord,
	MAX_VALUE_LENGTH,
	nfkc,
	replaceKanjiNumbers,
	splitItems,
	type ListItem,
} from "./text";

export type CountResult = { value: number | null; issue: NoteCode | null };

/** 回数・個数。«3回» «1,204» «3.0»。空白で離れた数（«3 5»）はつながない */
export function parseCount(raw: string): CountResult {
	if (raw.length > MAX_VALUE_LENGTH) return { value: null, issue: "count_invalid" };
	const text = replaceKanjiNumbers(nfkc(raw)).trim();
	if (isBlankWord(text)) return { value: null, issue: null };
	const matched = /^(\d{1,3}(?:,\d{3})+|\d+)(?:\.0+)?\s*(?:回目|回|件|個|つ|点|times?)?$/i.exec(text);
	const digits = matched?.[1].replace(/,/g, "") ?? "";
	return digits !== "" && digits.length <= 7
		? { value: Number(digits), issue: null }
		: { value: null, issue: "count_invalid" };
}

export type PartyResult = { party: number | null; children: number | null; issue: NoteCode | null };

const ADULT = "(?:大人|おとな|成人|adults?)";
const CHILD =
	"(?:子供|子ども|こども|小人|小児|お子様|お子さま|未就学児|小学生|幼児|園児|乳児|乳幼児|赤ちゃん|ベビー|キッズ|child(?:ren)?|kids?)";
const SEX = "(?:男性|女性|男子|女子|男|女)";
const COUNT_AFTER = "\\s*[:x×(]?\\s*(\\d+)\\s*(?:名様?|人)?";
const COUNT_BEFORE = "(\\d+)\\s*(?:名様?|人)?\\s*(?:の)?";
/** «2卓» «1室» «個室1» «3階»。人数ではない数 */
const NOT_PEOPLE =
	/\d+\s*(?:番卓|番テーブル|卓|室|部屋|テーブル|ルーム|組|階|号室|番|tables?|rooms?)|(?:卓番?|個室|部屋|テーブル|ルーム|席番号?|tables?|rooms?|no\.?|#)\s*[:#]?\s*\d+(?!\d|\s*(?:名|人))/g;

/**
 * «4名» «大人2 子供1» «5〜6名» «2+1»。
 * **離れて書いてある数はつながない。** «4名 2卓» を詰めて読むと 42 人になり、店の席を全部止めてしまう
 */
export function parseParty(raw: string): PartyResult {
	const invalid: PartyResult = { party: null, children: null, issue: "count_invalid" };
	if (raw.length > MAX_VALUE_LENGTH) return invalid;
	const whole = replaceKanjiNumbers(nfkc(raw))
		.toLowerCase()
		// «子供1名(3歳)» の年齢を人数と読まない
		.replace(/\(?\s*\d+\s*(?:歳|才|ヶ月|か月|ヵ月|カ月)(?:児)?\s*\)?/g, " ")
		.replace(/(\d)\.0+(?!\d)/g, "$1")
		.replace(/(\d),(?=\d{3}(?!\d))/g, "$1");
	if (isBlankWord(whole)) return { party: null, children: null, issue: null };
	if (/\d\.\d/.test(whole) || hasUnreadNumeral(whole)) return invalid;
	let text = whole.replace(NOT_PEOPLE, " ");
	const hasExtra = text !== whole;
	const isIncluded = /うち|内|含/.test(text);
	const isAdded = /[+&]|と/.test(text);
	const isTotalWritten =
		/計|総勢|全部で/.test(text) ||
		new RegExp(`^(?!\\D*(?:${ADULT}|${CHILD}))\\D*\\d+\\s*(?:名様?|人)?\\s*[(:、,]`).test(text);
	const take = (word: string): number | null => {
		let sum: number | null = null;
		const add = (_: string, count: string) => {
			sum = (sum ?? 0) + Number(count);
			return " ";
		};
		text = text.replace(new RegExp(`${word}${COUNT_AFTER}`, "g"), add);
		text = text.replace(new RegExp(`${COUNT_BEFORE}${word}`, "g"), add);
		return sum;
	};
	const children = take(CHILD);
	const adults = take(ADULT);
	// «男2 女2»。大人の数が書いてあれば、男女はその内訳
	const bySex = take(SEX);
	const isApprox = /約|くらい|ぐらい|前後|程度|以上|以下|未定|予定|\?/.test(text);
	// «4名×2» は 4 人の組が 2 つ
	const times = /(\d+)\s*(?:名様?|人)?\s*[x×*]\s*(\d+)/.exec(text);
	if (times) {
		const party = (adults ?? 0) + (children ?? 0) + Number(times[1]) * Number(times[2]);
		return checkParty(party, children, "count_multiplied") ?? invalid;
	}
	const rest = text
		// «4(1)» の括弧は、子どもの数を書いたもの
		.replace(/\(\s*(\d+)\s*\)/g, "+$1")
		// «4名(男2 女2)» の内訳は人数に足さない
		.replace(/\([^()]*\)/g, "")
		.replace(/[^\d\-~〜,、+/]+/g, " ")
		.replace(/\s*([-~〜,、+/])\s*/g, "$1")
		.trim();
	let issue: NoteCode | null = isApprox ? "count_approx" : hasExtra ? "count_extra" : null;
	// «2人+赤ちゃん»。数の書いていない子どもがいる
	if (new RegExp(`${CHILD}(?!\\s*(?:な|無)し)`).test(text)) issue = "count_child_unclear";

	const grown = adults ?? bySex;
	if (grown !== null) {
		const known = grown + (children ?? 0);
		const counts: string[] = rest.match(/\d+/g) ?? [];
		const others = counts.reduce((sum, count) => sum + Number(count), 0);
		if (others === 0) return checkParty(known, children, issue) ?? invalid;
		// «5名(大人4、子供1)» «大人4 子供1 計5» «4名 男2女2» は合計が書いてある。
		// «大人4名、学生1名» は大人でも子どもでもない人なので足す。席が足りない方が困る
		const isTotal = (isTotalWritten && others >= known) || (adults === null && others === known);
		const party = isTotal ? others : known + others;
		return checkParty(party, children, party === known ? issue : "count_child_unclear") ?? invalid;
	}
	let party: number;
	let child = children;
	let m = /^(\d+)(?:[-~〜,、/])(\d+)$/.exec(rest);
	if (m) {
		// 席が足りない方が困るので、多い方で取る
		party = Math.max(Number(m[1]), Number(m[2]));
		issue = "count_range";
	} else if ((m = /^(\d+)\+(\d+)$/.exec(rest))) {
		party = isAdded ? Number(m[1]) + Number(m[2]) : Number(m[1]);
		child = child ?? Number(m[2]);
		issue = "count_child_unclear";
	} else if ((m = /^(\d+)[+,、\-~〜/]*$/.exec(rest))) {
		party = Number(m[1]);
		if (children !== null && isAdded) party += children;
		else if (children !== null && !isIncluded) issue = "count_child_unclear";
	} else if (children !== null && rest === "") party = children;
	else {
		// «19:00 4名» «A1 4名»。«名» の付いた数が 1 つだけなら、それが人数
		const people = [...text.matchAll(/(\d+)\s*(?:名|人)/g)];
		if (people.length !== 1 || !/^\d+(?: \d+)+$/.test(rest)) return invalid;
		party = Number(people[0][1]) + (children !== null && isAdded ? children : 0);
		issue = "count_extra";
	}
	return checkParty(party, child, issue) ?? invalid;
}

function checkParty(party: number, children: number | null, issue: NoteCode | null): PartyResult | null {
	if (party < 1 || party > 1000 || (children ?? 0) > party) return null;
	return { party, children, issue };
}

export type TaxMark = "included" | "excluded" | null;

/** 見出し・欄の中の «税込» «税抜» «+税» */
export function readTaxMark(text: string): TaxMark {
	const key = nfkc(text).replace(/\s/g, "");
	const included = /税込|内税|^込み?$|taxincl/i.test(key);
	const excluded = /税抜|税別|外税|^抜き?$|本体価格|\+税|プラス税|taxexcl/i.test(key);
	// «税込/税抜» のような列の名前は、どちらとも言っていない
	return included === excluded ? null : included ? "included" : "excluded";
}

export type PriceResult = {
	/** 円。«時価» は null */
	amount: number | null;
	tax: TaxMark;
	/** «並 800円 / 大 1,000円» */
	sizes: readonly { name: string; amount: number }[];
	/** 値段の代わりに見せる言葉（«時価»） */
	note: string | null;
	issue: NoteCode | null;
};

/** «お一人様 3,500円» «2個 500円» の 1 と 2 は値段ではない */
const NOT_UNIT = "(?![\\d,]*\\s*(?:人|名|個|本|杯|枚|皿|貫|切|つ|種|品|分|時間|g|kg|ml|cc|cm|%))";
const YEN = `(?:[¥\\\\]\\s*)?(\\d{1,3}(?:,\\d{3})+|\\d+)${NOT_UNIT}(?:\\.0+)?\\s*(?:円|yen|jpy|-(?!\\d))?`;
const YEN_PATTERN = new RegExp(YEN, "gi");
const ON_REQUEST = /時価|応相談|要相談|要問|お問い?合わ?せ|ask|時期により|日替わ?り/i;

const FOREIGN_CURRENCY = /[$€£₩฿]|\b(?:usd|eur|gbp|krw|cny|twd|hkd)\b|\d\s*(?:ドル|ユーロ|ポンド|ウォン|元|バーツ)/i;

export function parsePrice(raw: string): PriceResult {
	const none: PriceResult = { amount: null, tax: null, sizes: [], note: null, issue: null };
	if (raw.length > MAX_VALUE_LENGTH) return { ...none, issue: "price_invalid" };
	const text = collapseSpaces(
		replaceKanjiNumbers(nfkc(raw))
			// 点で 3 桁を区切る書き方は使われない。«880.00» の小数だけを落とす
			.replace(/(\d)\.0+(?!\d)/g, "$1"),
	);
	if (isBlankWord(text)) return none;
	// «$10» を 10 円にしない。«1億» «5二» のように読み切れない数も、前の数だけを取らない
	if (FOREIGN_CURRENCY.test(text) || hasUnreadNumeral(text)) return { ...none, issue: "price_invalid" };
	const amounts = [...text.matchAll(YEN_PATTERN)].map((m) => ({
		value: Number(m[1].replace(/,/g, "")),
		at: m.index ?? 0,
		end: (m.index ?? 0) + m[0].length,
	}));
	if (amounts.length === 0) {
		if (/^(?:無料|サービス|free|0円)$/i.test(text)) return { ...none, amount: 0 };
		if (ON_REQUEST.test(text)) return { ...none, note: cutText(text, 50), issue: "price_on_request" };
		return { ...none, issue: "price_invalid" };
	}
	if (/^\s*[-▲△−]/.test(text)) return { ...none, issue: "price_invalid" };
	if (amounts.some(({ value }) => value > 100_000_000)) return { ...none, issue: "price_invalid" };

	// «1,200円（税込 1,320円）»: 客に見せるのは税込なので、税込と書いてある方を取る。
	// 2 つの差が消費税の幅に収まるときだけ（«S 500円 M 700円（税込）» は大きさの違い）
	const mark = /税込み?/.exec(text);
	if (mark && amounts.length === 2) {
		const [low, high] = [...amounts].sort((a, b) => a.value - b.value);
		if (high.value > low.value && high.value <= Math.ceil(low.value * 1.1) + 1) {
			const end = mark.index + mark[0].length;
			const next = amounts.find(({ at }) => at >= end && /^[\s:¥\\]*$/.test(text.slice(end, at)));
			return { ...none, amount: (next ?? high).value, tax: "included" };
		}
	}
	const tax = readTaxMark(text);
	if (amounts.length === 1) {
		const isOpenEnded = /[~〜]|から|以上|より/.test(text.slice(amounts[0].end));
		return { ...none, amount: amounts[0].value, tax, issue: isOpenEnded ? "price_range" : null };
	}

	// 大きさごとの値段。名前が全部に付いているときだけ分ける
	const named = [...text.matchAll(new RegExp(`([^\\d\\s¥\\\\/,、:~〜()]{1,12})\\s*[:]?\\s*${YEN}`, "gi"))].map((m) => ({
		name: m[1].trim(),
		amount: Number(m[2].replace(/,/g, "")),
	}));
	if (named.length === amounts.length && new Set(named.map(({ name }) => name)).size === named.length)
		return { ...none, amount: named[0].amount, tax, sizes: named, issue: "price_to_sizes" };
	return {
		...none,
		tax,
		note: cutText(text, 50),
		issue: /[~〜]/.test(text) && amounts.length === 2 ? "price_range" : "price_multiple",
	};
}

const YES = new Set(
	"1,○,〇,◯,●,◎,✓,✔,レ,有,有り,あり,はい,可,可能,希望,希望する,許可,許可する,同意,同意する,同意済,同意済み,同意あり,承諾,承諾済,承諾済み,受け取る,受信する,配信,配信する,配信可,配信中,受信中,受信可,登録,登録済,登録済み,希望あり,opt-in,optin,subscribed,対象,該当,on,yes,y,true,t,ok,表示,公開,販売中,vip,常連,要注意,停止,停止中,拒否,不要,お断り,出禁".split(
		",",
	),
);
const NO = new Set(
	"0,×,✕,✖,x,無,無し,なし,いいえ,否,不可,希望しない,許可しない,同意しない,未同意,受け取らない,受信しない,配信しない,配信不可,対象外,非該当,off,no,n,false,f,ng,非表示,非公開,販売停止,-,ー".split(
		",",
	),
);

/**
 * はい / いいえ。空は null（«いいえ» と «書いていない» を分ける）。
 * «停止» «拒否» は «お知らせを断った» のような列で使われるので «はい»。同意の列では呼ぶ側が先に見る
 */
export function parseFlag(raw: string): { value: boolean | null; issue: NoteCode | null } {
	const text = nfkc(raw).replace(/\s/g, "").toLowerCase().replace(/\.0+$/, "");
	if (text === "" || text === "不明" || text === "未確認") return { value: null, issue: null };
	if (YES.has(text)) return { value: true, issue: null };
	if (NO.has(text)) return { value: false, issue: null };
	return { value: null, issue: "flag_unknown" };
}

const LIST_SEPARATOR = /[、,，・/／;；|｜\n\t]/;

/** «えび、そば» «えび・かに» «卵/乳»。括弧の中と「」の中では割らない */
export function parseItems(raw: string, max = 50): ListItem[] {
	const text = raw.trim();
	if (isBlankWord(text)) return [];
	const seen = new Set<string>();
	return splitItems(text, LIST_SEPARATOR)
		.filter(({ text: item, isLiteral }) => {
			if ((!isLiteral && isBlankWord(item)) || seen.has(item)) return false;
			seen.add(item);
			return true;
		})
		.slice(0, max);
}

export const parseList = (raw: string, max = 50): string[] => parseItems(raw, max).map(({ text }) => text);
