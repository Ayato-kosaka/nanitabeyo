/**
 * #2194 メニューの表に書かれたアレルギーの言葉を、決まった項目へ当てる。
 *
 * 【設計】
 * - 項目の一覧は消費者庁の表示の 29 品目（義務 9・推奨 20。2026 年 4 月の版）。数年ごとに変わる。
 * - **当たらなかった言葉は必ず返す。** 落とすと «入っていない» に見え、客の命に関わる。
 *   «醤油»（大豆と小麦）や «麦» のように 1 つに決まらない言葉も、当てずに返す。
 */
import { isNoneText, nfkc, toKatakana } from "./text";

export type AllergenWord = { code: string; label: string; words: readonly string[] };

const define = (code: string, label: string, words: string): AllergenWord => ({
	code,
	label,
	words: [label, ...words.split(",")],
});

export const ALLERGEN_WORDS: readonly AllergenWord[] = [
	define("shrimp", "えび", "海老,蝦,shrimp,prawn"),
	define("cashew", "カシューナッツ", "カシュー,cashew,cashewnuts"),
	define("crab", "かに", "蟹,crab"),
	define("walnut", "くるみ", "胡桃,walnut,walnuts"),
	define("wheat", "小麦", "小麦粉,wheat"),
	define("buckwheat", "そば", "蕎麦,そば粉,蕎麦粉,buckwheat,soba"),
	define("egg", "卵", "たまご,玉子,鶏卵,鶏の卵,egg,eggs"),
	define("milk", "乳", "乳製品,牛乳,乳成分,乳成分を含む,ミルク,チーズ,バター,milk,dairy"),
	define("peanut", "落花生", "ピーナッツ,ピーナツ,peanut,peanuts"),
	define("almond", "アーモンド", "almond,almonds"),
	define("abalone", "あわび", "鮑,abalone"),
	define("squid", "いか", "烏賊,squid"),
	define("salmon_roe", "いくら", "すじこ,筋子,salmonroe"),
	define("orange", "オレンジ", "orange"),
	define("kiwi", "キウイフルーツ", "キウイ,キーウィ,キウィ,kiwi,kiwifruit"),
	define("beef", "牛肉", "牛,beef"),
	define("sesame", "ごま", "胡麻,ゴマ油,ごま油,sesame"),
	define("salmon", "さけ", "鮭,サーモン,しゃけ,salmon"),
	define("mackerel", "さば", "鯖,mackerel"),
	define("soybean", "大豆", "だいず,soy,soybean,soybeans"),
	define("chicken", "鶏肉", "鶏,とり肉,鳥肉,chicken"),
	define("banana", "バナナ", "banana"),
	define("pistachio", "ピスタチオ", "pistachio"),
	define("pork", "豚肉", "豚,pork"),
	define("macadamia", "マカダミアナッツ", "マカダミア,macadamia"),
	define("peach", "もも", "桃,peach"),
	define("yam", "やまいも", "山芋,山いも,長芋,yam"),
	define("apple", "りんご", "林檎,apple"),
	define("gelatin", "ゼラチン", "gelatin,gelatine"),
];

const keyOf = (text: string) =>
	toKatakana(
		nfkc(text)
			.toLowerCase()
			.replace(/[\s・()]/g, ""),
	);

const indexes = new WeakMap<readonly AllergenWord[], Map<string, string>>();
function indexOf(dictionary: readonly AllergenWord[]): Map<string, string> {
	let index = indexes.get(dictionary);
	if (!index) {
		index = new Map(
			dictionary.flatMap(({ code, words }) => [code, ...words].map((word) => [keyOf(word), code] as const)),
		);
		indexes.set(dictionary, index);
	}
	return index;
}

export type AllergensResult = {
	codes: readonly string[];
	/** 一覧に無い言葉。店に確かめてもらう */
	unknown: readonly string[];
	/** «なし» と書いてある */
	isNone: boolean;
};

export function parseAllergens(raw: string, dictionary: readonly AllergenWord[] = ALLERGEN_WORDS): AllergensResult {
	const text = nfkc(raw).trim();
	if (text === "") return { codes: [], unknown: [], isNone: false };
	if (isNoneText(text) || /^(?:使用なし|不使用|[-×✕]|0|false|no)$/i.test(text))
		return { codes: [], unknown: [], isNone: true };
	const index = indexOf(dictionary);
	const codes: string[] = [];
	const unknown: string[] = [];
	const lookUp = (part: string) =>
		index.get(keyOf(part.replace(/^(?:\(|含む[:：]?)|(?:を含む|含む|使用|\))$/g, "").trim()));
	for (const whole of text.split(/[、,・/;|\n\t\s]+/)) {
		// «乳(チーズ» «バター)»。中まで見て、分かる言葉は当てる。打ち消しがあるものは当てずに返す
		const isDenied = /不使用|なし|無し|除|抜き/.test(whole);
		const parts = lookUp(whole) !== undefined || isDenied ? [whole] : whole.split(/[()]/);
		for (const part of parts) {
			if (/^[()\s]*$/.test(part)) continue;
			const code = isDenied ? undefined : lookUp(part);
			if (code === undefined) unknown.push(part);
			else if (!codes.includes(code)) codes.push(code);
		}
	}
	return { codes, unknown, isNone: false };
}
