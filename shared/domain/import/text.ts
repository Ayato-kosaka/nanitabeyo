/**
 * #2194 取り込みで使う、文字の直し方。
 *
 * 【設計】
 * - **名前とメモに NFKC を掛けない。** `神`（U+FA19）や `㈱`・`①` が別の字に変わり、店が打った名前と
 *   違うものが入る。幅だけを直す foldWidth を使う。日付・数・見出しのように字の形が意味を持たない欄だけ NFKC。
 * - 突き合わせの鍵（nameKey・kanaKey）は異体字まで寄せるが、鍵は比べるためだけに使い、画面にも DB にも出さない。
 */

const ASCII_ONLY = /^[\x20-\x7e]*$/;

/** 全角の英数字と空白を半角へ、半角カナを全角へ。漢字と記号の字形は変えない */
export function foldWidth(text: string): string {
	if (ASCII_ONLY.test(text)) return text;
	return (
		text
			// 半角カナは濁点が別の字なので、続きごと合成する
			.replace(/[\uff61-\uff9f]+/g, (run) => run.normalize("NFKC"))
			// 分かれた濁点（一部の OS が書き出す形）をまとめる
			.replace(/[\u3041-\u30fe][\u3099\u309a]/g, (pair) => pair.normalize("NFC"))
			.replace(/[\uff01-\uff5e]/g, (char) => String.fromCharCode(char.charCodeAt(0) - 0xfee0))
			.replace(/[\u3000\u00a0\u2000-\u200a\u202f]/g, " ")
			.replace(/[\u200b\u200c\u200e\u200f\u2060\ufeff\u00ad]/g, "")
	);
}

/** 字の形が意味を持たない欄（日付・数・見出し）用 */
export function nfkc(text: string): string {
	return ASCII_ONLY.test(text) ? text : text.normalize("NFKC").replace(/[\u200b\u200e\u200f\u2060\ufeff]/g, "");
}

export function collapseSpaces(text: string): string {
	return text.replace(/\s+/g, " ").trim();
}

/** 表計算ソフトが出すエラーと、DB の «空» がそのまま書き出されたもの */
const EXPORTED_BLANK = /^(?:NULL|null|\\N|#N\/A|#REF!|#VALUE!|#NAME\?|#DIV\/0!|#NUM!|#+)$/;

/**
 * 1 つの欄の外側を剥がす。
 *
 * - `="09012345678"`: 先頭の 0 を守るために、台帳の側が付けた書き方
 * - `'+81...`: 表計算ソフトの «文字として扱う» 印と、こちらの書き出し（export.ts）が付ける無害化の印
 */
export function cleanCell(raw: string | undefined): string {
	if (!raw) return "";
	let text = raw.trim();
	if (text.length === 0) return "";
	const formula = /^="([\s\S]*)"$/.exec(text);
	if (formula) text = formula[1].replace(/""/g, '"').trim();
	if (text.charCodeAt(0) === 39 && /^'\s*[=+\-@＝＋－＠0-9]/.test(text)) text = text.slice(1);
	return EXPORTED_BLANK.test(text) ? "" : text;
}

const BLANK_WORDS = new Set(
	(
		"なし,無し,無,ナシ,特になし,特に無し,とくになし,該当なし,不明,未登録,未記入,未入力,未設定,記入なし,空欄,名無し,名前なし,ななし," +
		"n/a,na,none,nil,unknown,-,--,---,*,**,***,.,?,??,x,×"
	).split(","),
);

/** «書いてあるが、値は無い» と言っている欄か */
export function isBlankWord(text: string): boolean {
	const key = nfkc(text)
		.replace(/[ーｰ―—–‐−─]/g, "-")
		.trim()
		.toLowerCase();
	return key === "" || BLANK_WORDS.has(key);
}

/** ひらがなをカタカナへ。`ゔ` `ゝ` `ゞ` も含む */
export function toKatakana(text: string): string {
	return text.replace(/[\u3041-\u3096\u309d\u309e]/g, (char) => String.fromCharCode(char.charCodeAt(0) + 0x60));
}

const KANJI_DIGITS: Readonly<Record<string, number>> = {
	〇: 0,
	零: 0,
	一: 1,
	二: 2,
	三: 3,
	四: 4,
	五: 5,
	六: 6,
	七: 7,
	八: 8,
	九: 9,
	壱: 1,
	弐: 2,
	参: 3,
};
const KANJI_UNITS: Readonly<Record<string, number>> = { 十: 10, 百: 100, 千: 1000 };

/** 二十三 → 23、千二百 → 1200、二〇二六 → 2026。漢数字でなければ null */
export function kanjiNumber(text: string): number | null {
	if (!/^[〇零一二三四五六七八九壱弐参十百千万]+$/.test(text)) return null;
	if (!/[十百千万]/.test(text)) return Number([...text].map((char) => KANJI_DIGITS[char]).join(""));
	let total = 0;
	let section = 0;
	let digit = 0;
	for (const char of text) {
		if (char === "万") {
			total += (section + digit || 1) * 10000;
			section = 0;
			digit = 0;
		} else if (KANJI_UNITS[char]) {
			section += (digit || 1) * KANJI_UNITS[char];
			digit = 0;
		} else {
			digit = KANJI_DIGITS[char];
		}
	}
	return total + section + digit;
}

/** 単位の付いた漢数字だけを算用数字にする（«三田» のような地名・人名は触らない） */
export function replaceKanjiNumbers(text: string): string {
	return text.replace(/([〇零一二三四五六七八九壱弐参十百千万]+)(?=\s*(?:年|月|日|時|分|名|人|円|つ))/g, (run) =>
		String(kanjiNumber(run) ?? run),
	);
}

/** 見出しを比べるための鍵。括弧の中（«ハイフンなし» など）は別に持つ */
export function headerKeys(header: string): { full: string; bare: string } {
	const base = nfkc(header)
		.toLowerCase()
		.replace(/必須|任意|\s/g, "");
	const strip = (text: string) => text.replace(/[()[\]{}【】「」『』〔〕<>*※:：/・_\-.,、。#＃"'’&＆|]/g, "");
	return { full: strip(base), bare: strip(base.replace(/[([{【〔（][^)\]}】〕）]*[)\]}】〕）]/g, "")) };
}

/**
 * 同じ人の書き分けとして現れる字。左が鍵に使う字。
 * 互換漢字（神・福 など）は NFKC で寄るので、ここには NFKC で寄らないものだけを置く
 */
const VARIANTS: readonly string[] =
	"高髙 崎﨑嵜 辺邊邉 斎斉齋齊 浜濱濵 沢澤 島嶋嶌 広廣 国國 真眞 恵惠 徳德 瀬瀨 桜櫻 栄榮 学學 豊豐 曽曾 吉𠮷 礼禮 実實 寿壽 蔵藏 竜龍 関關".split(
		" ",
	);
const VARIANT_MAP = new Map(
	VARIANTS.flatMap((group) => {
		const [key, ...others] = [...group];
		return others.map((other) => [other, key] as const);
	}),
);
const VARIANT_PATTERN = new RegExp(`[${[...VARIANT_MAP.keys()].join("")}]`, "gu");

/** 名前を比べるための鍵。空白・中点・異体字・大文字小文字の差を消す */
export function nameKey(name: string | null): string {
	if (!name) return "";
	return foldWidth(name)
		.replace(/[\ufe00-\ufe0f]|[\u{e0100}-\u{e01ef}]/gu, "")
		.normalize("NFKC")
		.replace(/[\s・.,'’\-‐=()]/g, "")
		.replace(VARIANT_PATTERN, (char) => VARIANT_MAP.get(char) ?? char)
		.toLowerCase();
}

/** 読みを比べるための鍵。濁点の有無や長音の打ち間違いは寄せない（別の人を同じにしないため） */
export function kanaKey(kana: string | null): string {
	return kana ? toKatakana(nameKey(kana)) : "";
}

/** 長い文字列を鍵にするための、短い印。安全のための用途には使わない */
export function shortHash(text: string): string {
	let h1 = 0xdeadbeef;
	let h2 = 0x41c6ce57;
	for (let i = 0; i < text.length; i += 1) {
		const code = text.charCodeAt(i);
		h1 = Math.imul(h1 ^ code, 2654435761);
		h2 = Math.imul(h2 ^ code, 1597334677);
	}
	h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
	h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
	return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

/** 文字数（コードポイント）で切る。DB の char_length と同じ数え方 */
export function truncate(text: string, max: number): string {
	if (text.length <= max) return text;
	const chars = [...text];
	return chars.length <= max ? text : chars.slice(0, max).join("");
}
