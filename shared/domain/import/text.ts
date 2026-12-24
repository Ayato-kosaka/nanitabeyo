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

/**
 * 数・値段・日付・電話の欄として読む長さの上限。文の入った列も «数の列か» を確かめるために読むので、
 * 上限が無いと、長い 1 欄だけで画面が固まる
 */
export const MAX_VALUE_LENGTH = 200;

export function collapseSpaces(text: string): string {
	return text.replace(/\s+/g, " ").trim();
}

/** 表計算ソフトが出すエラーと、DB の «空» がそのまま書き出されたもの */
const EXPORTED_BLANK = /^(?:NULL|null|\\N|#N\/A|#REF!|#VALUE!|#NAME\?|#DIV\/0!|#NUM!|#+)$/;

/** 顧客の書き出しの権限が無い人に、だれか分かる項目の代わりに出す言葉（export.ts）。読むときは «書いていない» と同じ */
export const HIDDEN_VALUE = "（伏せています）";

/** 先頭の `'` を取ってよい欄。`'` 自身で始まる値は、書き出しのときに `'` を 1 つ重ねてある */
const QUOTE_MARK = /^'(?='*(?:\s|[=+\-@＝＋－＠0-9]|(?:NULL|null|\\N|#[^']*)$))/;

/** 書き出しで `'` を付ける欄か。付けないと式として動くか、読み戻したときに別の値になる */
export const needsQuoteMark = (text: string): boolean =>
	/^(?:\s*[=+\-@＝＋－＠]|[\t\r\n])/.test(text) || QUOTE_MARK.test(text) || EXPORTED_BLANK.test(text);

/**
 * 1 つの欄の外側を剥がす。
 *
 * - `="09000000001"`: 先頭の 0 を守るために、台帳の側が付けた書き方
 * - `'+81...`: 表計算ソフトの «文字として扱う» 印と、こちらの書き出し（export.ts）が付ける印
 */
export function cleanCell(raw: string | undefined): string {
	if (!raw) return "";
	let text = raw.trim();
	if (text.length === 0) return "";
	const formula = /^="([\s\S]*)"$/.exec(text);
	if (formula) text = formula[1].replace(/""/g, '"').trim();
	if (QUOTE_MARK.test(text)) return text.slice(1).trim();
	return EXPORTED_BLANK.test(text) || text === HIDDEN_VALUE ? "" : text;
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

const KANJI_DIGITS = "〇一二三四五六七八九";
const KANJI_DIGIT_ALIASES: Readonly<Record<string, string>> = { 零: "〇", 壱: "一", 弐: "二", 参: "三" };
const KANJI_UNITS: Readonly<Record<string, number>> = { 十: 10, 百: 100, 千: 1000 };
const KANJI_NUMERAL = "〇零一二三四五六七八九壱弐参十百千万";
const ARABIC = "(?:\\d{1,3}(?:,\\d{3})+|\\d+)(?:\\.\\d+)?";

const kanjiDigits = (text: string) =>
	Number([...text].map((char) => KANJI_DIGITS.indexOf(KANJI_DIGIT_ALIASES[char] ?? char)).join(""));

/**
 * 二十三 → 23、二〇二六 → 2026、1万5千 → 15000、1.5万 → 15000、15千 → 15000。
 * 算用数字と漢数字の混ざった書き方も 1 つの数として読む。読み方が決まらなければ null
 */
export function readNumeral(text: string): number | null {
	const tokens = text.match(new RegExp(`${ARABIC}|[〇零一二三四五六七八九壱弐参]+|[十百千万]`, "g")) ?? [];
	if (tokens.length === 0 || tokens.join("") !== text) return null;
	let total = 0;
	let section = 0;
	let pending: number | null = null;
	let hasMan = false;
	let smallest = Infinity;
	for (const token of tokens) {
		if (token === "万") {
			if (hasMan) return null;
			total = (section === 0 && pending === null ? 1 : section + (pending ?? 0)) * 10_000;
			[section, pending, hasMan, smallest] = [0, null, true, Infinity];
		} else if (KANJI_UNITS[token]) {
			const unit = KANJI_UNITS[token];
			// «31十» のような並びは、2 つの数がつながったもの。会計の «15千円» だけは 1 つの数
			const isWide = pending !== null && pending >= 10;
			if (unit >= smallest || (isWide && (unit !== 1000 || section > 0 || hasMan))) return null;
			section += (pending ?? 1) * unit;
			[pending, smallest] = [null, unit];
		} else {
			if (pending !== null) return null;
			pending = /^\d/.test(token) ? Number(token.replace(/,/g, "")) : kanjiDigits(token);
		}
	}
	const tail = pending ?? 0;
	if (tail >= smallest || (hasMan && section + tail >= 10_000)) return null;
	const value = total + section + tail;
	const rounded = Math.round(value);
	return Math.abs(value - rounded) < 1e-6 ? rounded : null;
}

const NUMERAL_RUN = new RegExp(`(?:${ARABIC}|[${KANJI_NUMERAL}])+`, "g");

/**
 * 漢数字を算用数字にする。漢数字だけの並びは、単位が続くときだけ（«三田» のような地名・人名は触らない）。
 * 算用数字に続く «万» «千» は、**前の数ごと** 1 つの数に直す。漢字だけを置き換えると «1万円» が 110000 円になる
 */
export function replaceKanjiNumbers(text: string): string {
	if (!/[〇零一二三四五六七八九壱弐参十百千万]/.test(text)) return text;
	return text.replace(NUMERAL_RUN, (run: string, at: number) => {
		const hasKanji = /[^\d,.]/.test(run);
		const isMixed = /\d/.test(run);
		if (!hasKanji) return run;
		if (
			isMixed
				? !/[十百千万]/.test(run)
				: !/^\s*[年月日時分名人円つ回件個]/.test(text.slice(at + run.length, at + run.length + 8))
		)
			return run;
		return String(readNumeral(run) ?? run);
	});
}

/** 数のすぐ後ろに、読めなかった漢数字や大きい単位が残っている（«1億» «5二»）。前の数だけを取ってはいけない */
export const hasUnreadNumeral = (text: string): boolean => /\d[〇零一二三四五六七八九壱弐参十百千万億兆萬]/.test(text);

/**
 * «無い» と言っている文か。«アレルギーなし» «無し（確認済）» «特に無し。»。
 * 括弧の中に «確かめた» 以外のことが書いてあれば、無いとは言い切らない
 */
export function isNoneText(text: string): boolean {
	const key = nfkc(text)
		.toLowerCase()
		.replace(/\((?!要|未)[^()]*(?:確認|済|聴取|時点|現在)[^()]*\)/g, "")
		.replace(/[\s。.、,!・:]/g, "")
		.replace(/(.)(?:と?確認済み?|済み?)$/, "$1")
		.replace(
			/^(?:食物|アレルギー|苦手なもの|苦手|現在|今のところ|いまのところ|その他|ほか|他|は|も|特に|とくに|特)+/,
			"",
		);
	return /^(?:なし|ない|無し|無い|無|ナシ)(?:です)?$|^(?:該当|問題)(?:な|無)し$|^あ?りません$|^ございません$|^(?:none|nothing|nil)$/.test(
		key,
	);
}

// ---------------------------------------------------------------------------
// 1 つの欄に並べた値
// ---------------------------------------------------------------------------

export type ListItem = {
	text: string;
	/** 「」で囲んであった。中の区切りや «なし» も、書いてあるとおりの値 */
	isLiteral: boolean;
};

/**
 * 並びを割る。**括弧の中と、「」で囲んだ値の中では割らない。**
 * 「」は書き出しが付ける（quoteItem）。値の中の «・» や «/» を区切りと読むと、上げ直しで値が 2 つに割れる
 */
export function splitItems(text: string, separator: RegExp): ListItem[] {
	const items: ListItem[] = [];
	let depth = 0;
	let isPaired = true;
	for (const char of text) {
		if (char === "(" || char === "（") depth += 1;
		else if (char === ")" || char === "）") depth -= 1;
		if (depth < 0) isPaired = false;
	}
	// 閉じていない括弧は、ただの文字として扱う
	isPaired = isPaired && depth === 0;
	depth = 0;
	let current = "";
	const flush = () => {
		const kept = collapseSpaces(current);
		if (kept !== "") items.push({ text: kept, isLiteral: false });
		current = "";
	};
	for (let at = 0; at < text.length; at += 1) {
		const char = text[at];
		if (char === "「" && current.trim() === "") {
			let end = text.indexOf("」", at + 1);
			while (end !== -1 && text[end + 1] === "」") end = text.indexOf("」", end + 2);
			let next = end + 1;
			while (end !== -1 && next < text.length && /[ \u3000]/.test(text[next])) next += 1;
			if (end !== -1 && (next >= text.length || separator.test(text[next]))) {
				items.push({ text: text.slice(at + 1, end).replace(/」」/g, "」"), isLiteral: true });
				current = "";
				at = next;
				continue;
			}
		}
		if (isPaired && (char === "(" || char === "（")) depth += 1;
		else if (isPaired && (char === ")" || char === "）")) depth -= 1;
		if (depth === 0 && separator.test(char)) flush();
		else current += char;
	}
	flush();
	return items;
}

export const quoteItem = (text: string) => `「${text.replace(/」/g, "」」")}」`;

/** 見出しを比べるための鍵。full = 括弧の中（«ハイフンなし» など）もつなげたもの / bare = 括弧を除いたもの / inner = 括弧の中だけ */
export function headerKeys(header: string): { full: string; bare: string; inner: string } {
	const base = nfkc(header)
		.toLowerCase()
		.replace(/必須|任意|\s/g, "");
	const strip = (text: string) => text.replace(/[()[\]{}【】「」『』〔〕<>*※:：/・_\-.,、。#＃"'’&＆|]/g, "");
	const inner = [...base.matchAll(/[([{【〔（]([^)\]}】〕）]*)[)\]}】〕）]/g)].map(([, text]) => strip(text)).join("");
	return { full: strip(base), bare: strip(base.replace(/[([{【〔（][^)\]}】〕）]*[)\]}】〕）]/g, "")), inner };
}

/**
 * 同じ人の書き分けとして現れる字。左が鍵に使う字。
 * 互換漢字（神・福 など）は NFKC で寄るので、ここには NFKC で寄らないものだけを置く
 */
const VARIANTS: readonly string[] =
	"高髙 崎﨑嵜 辺邊邉 斎斉齋齊 浜濱濵 沢澤 島嶋嶌 広廣 国國 真眞 恵惠 徳德 瀬瀨 桜櫻 栄榮 学學 豊豐 曽曾 吉𠮷 礼禮 実實 寿壽 蔵藏 竜龍 関關".split(
		" ",
	);
export const VARIANT_MAP: ReadonlyMap<string, string> = new Map(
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
