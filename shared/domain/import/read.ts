/**
 * #2194 店が上げたファイル（CSV・TSV）と、表計算ソフトからの貼り付けを «表» として読む。
 *
 * 【設計】
 * - 文字の形も区切りも見出しの行も、店に聞かずに当てる。外したときのために全部を指定し直せる。
 * - **1 行も黙って捨てない。** 題・見出し・空行・合計の行も数え、`counts` を足すと必ずファイルの行数になる。
 * - 壊れた書き方（閉じていない引用符・引用符の中の生の引用符）で残り全部が 1 つの欄に飲み込まれるのが
 *   一番痛いので、おかしいと分かった所で «ただの文字» として読み直す。
 */
import { countHeaderHits, type ImportKind } from "./fields";
import { cleanCell, headerKeys, isBlankWord, nfkc } from "./text";

export const IMPORT_LIMITS = {
	maxBytes: 20 * 1024 * 1024,
	maxRows: 50_000,
	maxColumns: 200,
} as const;

export const TABLE_ENCODINGS = ["utf-8", "shift_jis", "euc-jp", "utf-16le", "utf-16be"] as const;
export type TableEncoding = (typeof TABLE_ENCODINGS)[number];
export const TABLE_DELIMITERS = [",", "\t", ";", "|"] as const;
export type TableDelimiter = (typeof TABLE_DELIMITERS)[number];

export type TableRow = {
	/** 表計算ソフトで見える行番号（1 から。空行も数える） */
	rowNo: number;
	cells: readonly string[];
};

export type TableCounts = {
	/** ファイルの中の行の数。下の 6 つの和と必ず同じ */
	total: number;
	data: number;
	header: number;
	/** 見出しより上の題・出力日など */
	before: number;
	blank: number;
	/** 終わりの «合計 123 件» など */
	footer: number;
	/** 途中にもう一度出てくる見出し（分けて書き出したファイルをつなげたもの） */
	repeatedHeader: number;
};

export type ImportTable = {
	/** 貼り付けは null */
	encoding: TableEncoding | null;
	delimiter: TableDelimiter;
	/** 見出しの行が無いファイルでは、全部空文字 */
	headers: readonly string[];
	headerRowNo: number | null;
	rows: readonly TableRow[];
	counts: TableCounts;
	/** 閉じていない引用符があった行。ずれていないか見てもらう */
	unclosedQuoteRowNos: readonly number[];
	/** 読めなかった文字の数。多いときは文字の形を選び直してもらう */
	brokenChars: number;
};

export type ReadError =
	| "empty"
	| "too_large"
	| "too_many_rows"
	| "too_many_columns"
	/** 表計算ソフトの保存形式。CSV で保存し直すか、貼り付けてもらう */
	| "spreadsheet_file"
	| "pdf_file"
	| "html_file"
	| "not_text"
	| "no_data";

export type ReadOptions = {
	kind?: ImportKind;
	encoding?: TableEncoding;
	delimiter?: TableDelimiter;
	/** 見出しの行。null は «見出しは無い»。省くと自動で探す */
	headerRowNo?: number | null;
};

export type ReadResult = { ok: true; table: ImportTable } | { ok: false; reason: ReadError; actual?: number };

// ---------------------------------------------------------------------------
// 文字の形
// ---------------------------------------------------------------------------

const startsWith = (bytes: Uint8Array, head: readonly number[]) => head.every((byte, i) => bytes[i] === byte);

function fileTypeError(bytes: Uint8Array): ReadError | null {
	if (startsWith(bytes, [0x50, 0x4b, 0x03, 0x04]) || startsWith(bytes, [0xd0, 0xcf, 0x11, 0xe0]))
		return "spreadsheet_file";
	if (startsWith(bytes, [0x25, 0x50, 0x44, 0x46])) return "pdf_file";
	return null;
}

/** 0x00 が偶数番目・奇数番目のどちらに偏るかで、BOM の無い UTF-16 を見分ける */
function guessUtf16(bytes: Uint8Array): TableEncoding | null {
	const length = Math.min(bytes.length, 4096);
	let even = 0;
	let odd = 0;
	for (let i = 0; i < length; i += 1) {
		if (bytes[i] !== 0) continue;
		if (i % 2 === 0) even += 1;
		else odd += 1;
	}
	if (even + odd < length / 20) return null;
	if (odd > even * 4) return "utf-16le";
	if (even > odd * 4) return "utf-16be";
	return null;
}

function decodeStrict(bytes: Uint8Array, encoding: TableEncoding): string | null {
	try {
		return new TextDecoder(encoding, { fatal: true }).decode(bytes);
	} catch {
		return null;
	}
}

const countOf = (text: string, pattern: RegExp) => (text.match(pattern) ?? []).length;

/**
 * Shift_JIS と EUC-JP の両方で «読めてしまう» ファイルを見分ける点。両方で読めるのは、ほぼ
 * «半角カナだけの Shift_JIS» と «普通の EUC-JP» の 2 つなので、半角カナの並びが言葉らしいかで決める
 * （EUC-JP を読み違えると «､｢･» のような記号と、頭に来ない小さい字・濁点が混じる）
 */
const HALF_KANA_WORD = /^(?:(?:[ｳｶ-ﾄﾊ-ﾎ]ﾞ|[ﾊ-ﾎ]ﾟ|[ｱ-ﾜﾝ])[ｧ-ｰ]?)+$/;
function sjisScore(text: string): number {
	let score = 2 * countOf(text, /[\u3041-\u3096\u30a1-\u30fa、。]/g) - 2 * countOf(text, /[\u3400-\u4dbf]/g);
	for (const run of text.match(/[\uff61-\uff9f]+/g) ?? [])
		score += HALF_KANA_WORD.test(run) ? run.length * 0.25 : run.length * -2;
	return score;
}
/** EUC-JP として見た点。かなと、よく使う漢字（第 1 水準）が多いほど大きい */
function eucScore(bytes: Uint8Array): number {
	let score = 0;
	for (let i = 0; i < bytes.length; i += 1) {
		const lead = bytes[i];
		if (lead < 0xa1) continue;
		if (lead === 0xa4 || lead === 0xa5) score += 2;
		else if (lead >= 0xb0) score += lead <= 0xcf ? 1 : -1;
		i += 1;
	}
	return score;
}
const knownHeaders = (text: string) =>
	Math.max(...text.split(/\r\n?|\n/, 5).map((line) => countHeaderHits(line.replace(/"/g, "").split(/[,\t;|]/))));
/** 見出しの言葉が多く読める方を取り、差が無ければ字の並びで決める */
function isEucJp(bytes: Uint8Array, sjis: string, eucjp: string): boolean {
	const byHeader = knownHeaders(eucjp.slice(0, 5000)) - knownHeaders(sjis.slice(0, 5000));
	return byHeader !== 0 ? byHeader > 0 : eucScore(bytes.subarray(0, 40_000)) > sjisScore(sjis.slice(0, 20_000));
}

export function decodeBytes(
	bytes: Uint8Array,
	forced?: TableEncoding,
): { text: string; encoding: TableEncoding; brokenChars: number } {
	const finish = (text: string, encoding: TableEncoding) => ({
		// 先頭の BOM と、古い DOS の終端・途切れた書き込みの 0x00 を落とす
		text: text.replace(/^\ufeff/, "").replace(/[\u0000\u001a]/g, ""),
		encoding,
		brokenChars: countOf(text, /\ufffd/g),
	});
	const loose = (encoding: TableEncoding) => finish(new TextDecoder(encoding).decode(bytes), encoding);

	if (forced) return loose(forced);
	if (startsWith(bytes, [0xef, 0xbb, 0xbf])) return loose("utf-8");
	if (startsWith(bytes, [0xff, 0xfe])) return loose("utf-16le");
	if (startsWith(bytes, [0xfe, 0xff])) return loose("utf-16be");
	const wide = guessUtf16(bytes);
	if (wide) return loose(wide);

	const utf8 = decodeStrict(bytes, "utf-8");
	if (utf8 !== null) return finish(utf8, "utf-8");
	const sjis = decodeStrict(bytes, "shift_jis");
	const eucjp = decodeStrict(bytes, "euc-jp");
	if (sjis !== null && eucjp !== null)
		return isEucJp(bytes, sjis, eucjp) ? finish(eucjp, "euc-jp") : finish(sjis, "shift_jis");
	if (sjis !== null) return finish(sjis, "shift_jis");
	if (eucjp !== null) return finish(eucjp, "euc-jp");
	// どの形でも読めない字が混じっている。1 文字のために全部を断らず、一番壊れない形で読む
	const candidates = (["utf-8", "shift_jis", "euc-jp"] as const).map(loose);
	return candidates.reduce((best, next) => (next.brokenChars < best.brokenChars ? next : best));
}

// ---------------------------------------------------------------------------
// 行と欄
// ---------------------------------------------------------------------------

const QUOTE = 34;
const LF = 10;
const CR = 13;
const SPACE = 32;
const EQUALS = 61;
/** 1 つの欄の長さの上限。これを超えて閉じない引用符は、閉じ忘れとみなす */
const MAX_QUOTED_LENGTH = 20_000;
/** 閉じ忘れが続くファイルでは探す長さを縮める。欄のたびに 2 万字を読み返すと、いつまでも終わらない */
const MAX_LONG_SEARCHES = 100;
const SHORT_QUOTED_LENGTH = 300;

export type ParsedRecords = { records: string[][]; unclosedQuoteRowNos: number[] };

/** 区切りを決めて読む。`maxRecords` は区切りを当てるための試し読み用 */
export function parseDelimited(text: string, delimiter: TableDelimiter, maxRecords = Infinity): ParsedRecords {
	const length = text.length;
	const separator = delimiter.charCodeAt(0);
	const records: string[][] = [];
	const unclosedQuoteRowNos: number[] = [];
	let record: string[] = [];
	let at = 0;

	// 引用符がもう出てこないファイルで、欄のたびに終わりまで探さないための控え
	let quoteFrom = -1;
	let quoteAt = -1;
	const nextQuote = (from: number): number => {
		if (quoteFrom >= 0 && from >= quoteFrom && (quoteAt === -1 || from <= quoteAt)) return quoteAt;
		quoteFrom = from;
		quoteAt = text.indexOf('"', from);
		return quoteAt;
	};
	const isFieldEnd = (index: number) => {
		if (index >= length) return true;
		const code = text.charCodeAt(index);
		return code === separator || code === LF || code === CR;
	};

	/** 引用符で囲まれた欄。閉じていないと分かったら null */
	let failures = 0;
	const readQuoted = (open: number): { value: string; next: number } | null => {
		const limit = failures < MAX_LONG_SEARCHES ? MAX_QUOTED_LENGTH : SHORT_QUOTED_LENGTH;
		let from = open + 1;
		let segment = from;
		let value = "";
		let hasBreak = false;
		let hasStray = false;
		for (;;) {
			const quote = nextQuote(from);
			if (quote === -1 || quote - open > limit) return null;
			if (text.charCodeAt(quote + 1) === QUOTE) {
				hasBreak = hasBreak || /[\r\n]/.test(text.slice(from, quote));
				value += text.slice(segment, quote + 1);
				from = quote + 2;
				segment = from;
				continue;
			}
			let end = quote + 1;
			while (text.charCodeAt(end) === SPACE && separator !== SPACE) end += 1;
			if (isFieldEnd(end)) return { value: value + text.slice(segment, quote), next: end };
			// 改行か、生の引用符をまたいだ先の «欄の頭» にある引用符は、次の欄の開き。いまの欄は閉じていなかった
			// （«"見本"花子,090-0000-0001,"窓ぎわ"» を 1 つの欄にしない）
			hasBreak = hasBreak || /[\r\n]/.test(text.slice(from, quote));
			let head = quote - 1;
			while (head > open && text.charCodeAt(head) === SPACE) head -= 1;
			const before = text.charCodeAt(head);
			if ((hasBreak || hasStray) && (before === separator || before === LF || before === CR)) return null;
			// 欄の途中に生の引用符がある（"彼は"鈴木"です"）。文字として残す
			hasStray = true;
			from = quote + 1;
		}
	};

	while (at < length && records.length < maxRecords) {
		let start = at;
		while (text.charCodeAt(start) === SPACE) start += 1;
		const code = text.charCodeAt(start);
		const open = code === QUOTE ? start : code === EQUALS && text.charCodeAt(start + 1) === QUOTE ? start + 1 : -1;
		let quoted: { value: string; next: number } | null = null;
		if (open !== -1) {
			quoted = readQuoted(open);
			if (!quoted) {
				failures += 1;
				const rowNo = records.length + 1;
				if (code === QUOTE && unclosedQuoteRowNos[unclosedQuoteRowNos.length - 1] !== rowNo)
					unclosedQuoteRowNos.push(rowNo);
			}
		}
		if (quoted) {
			record.push(quoted.value);
			at = quoted.next;
		} else {
			let end = at;
			while (end < length) {
				const char = text.charCodeAt(end);
				if (char === separator || char === LF || char === CR) break;
				end += 1;
			}
			record.push(text.slice(at, end));
			at = end;
		}

		if (at < length && text.charCodeAt(at) === separator) {
			at += 1;
			// 区切りで終わるファイルの、最後の空の欄
			if (at === length) record.push("");
			else continue;
		}
		records.push(record);
		record = [];
		if (text.charCodeAt(at) === CR) at += 1;
		if (text.charCodeAt(at) === LF) at += 1;
	}
	return { records, unclosedQuoteRowNos };
}

const isBlankRecord = (record: readonly string[]) => record.every((cell) => cell.trim() === "");

/** 同じ数の欄に分かれる行が多く、欄が多いほど «その区切り» らしい */
export function detectDelimiter(text: string): TableDelimiter {
	const sample = text.slice(0, 200_000);
	let best: TableDelimiter = ",";
	let bestScore = 0;
	for (const delimiter of ["\t", ",", ";", "|"] as const) {
		const { records } = parseDelimited(sample, delimiter, 200);
		const widths = new Map<number, number>();
		let filled = 0;
		for (const record of records) {
			if (isBlankRecord(record)) continue;
			filled += 1;
			widths.set(record.length, (widths.get(record.length) ?? 0) + 1);
		}
		for (const [width, count] of widths) {
			if (width < 2) continue;
			const score = (count / filled) * Math.log2(width + 1);
			if (score > bestScore) {
				bestScore = score;
				best = delimiter;
			}
		}
	}
	return best;
}

// ---------------------------------------------------------------------------
// 見出し
// ---------------------------------------------------------------------------

/** 客や予約の «中身» らしい欄か。見出しの行にはまず現れない */
export function looksLikeData(cell: string): boolean {
	const text = nfkc(cell).trim();
	if (text === "") return false;
	return (
		/^[+(]?\d[\d\-() ]{7,}\d$/.test(text) ||
		/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text) ||
		/^\d{1,4}[-/.年]\d{1,2}([-/.月]\d{1,2}日?)?/.test(text) ||
		/^\d{1,2}[:時]\d{0,2}/.test(text) ||
		/^[¥\\-]?[\d,]+(\.\d+)?円?$/.test(text)
	);
}

/** «見本 花子»。空白で分かれた、人の名前の形 */
const SPACED_NAME = /^[\u3041-\u9fff\uf900-\ufaff々]{1,6}[ \u3000]+[\u3041-\u9fff\uf900-\ufaff々]{1,6}$/;
const LOOK_BELOW_ROWS = 5;

const isNameColumn = (records: readonly string[][], row: number, column: number) =>
	records.slice(row + 1, row + 1 + LOOK_BELOW_ROWS).some((record) => SPACED_NAME.test(cleanCell(record[column])));

/**
 * «見本 花子,電話,コース» の «電話» は見出しではなく値。すぐ下か上の行にも同じ言葉が続くので分かる。
 * 上も見るのは、最後の行には下が無く、そこだけが見出しに見えてしまうため。
 */
function isRepeatedNearby(records: readonly string[][], row: number): boolean {
	const line = records[row].map(cleanCell);
	const isRepeatedIn = (rows: readonly string[][]) => {
		const others = rows.filter(
			(record) => !isBlankRecord(record) && record.some((cell, column) => cleanCell(cell) !== (line[column] ?? "")),
		);
		return line.some(
			(cell, column) =>
				cell !== "" && others.filter((record) => cleanCell(record[column]) === cell).length * 2 > others.length,
		);
	};
	return (
		isRepeatedIn(records.slice(row + 1, row + 1 + LOOK_BELOW_ROWS)) ||
		isRepeatedIn(records.slice(Math.max(row - LOOK_BELOW_ROWS, 0), row))
	);
}

/** «VIP» の列に «VIP» と書く表。言葉が繰り返されていても、欄が全部見出しの言葉か、名前の列の頭なら見出し */
function isClearlyHeader(records: readonly string[][], row: number, hits: number, filled: number): boolean {
	if (filled >= 3 && hits === filled) return true;
	return records[row].some(
		(cell, column) => countHeaderHits([cleanCell(cell)]) > 0 && isNameColumn(records, row, column),
	);
}

const WEEKDAY = /^[月火水木金土日祝](?:曜日?)?$/;

/**
 * 見出しではありえない、中身の行か。見出しの無いファイルで、1 人目の客を見出しとして捨てないために見る。
 * - «見本 花子,不明»: 値の無い欄を «不明» «なし» と書くのは中身だけ
 * - «見本 花子,電話»: 名前の形をした欄の、すぐ上か下にも名前がある
 * - «月,定休日»: 曜日のすぐ上か下にも曜日がある（曜日が横に並ぶ表の見出しなら、下は時刻）
 */
function isDataRow(records: readonly string[][], row: number): boolean {
	const near = [records[row - 1], records[row + 1]];
	return records[row].some((raw, column) => {
		const cell = cleanCell(raw);
		if (cell === "") return false;
		if (looksLikeData(cell) || (cell.length >= 2 && !/^[-*?]+$/.test(cell) && isBlankWord(cell))) return true;
		const shape = [SPACED_NAME, WEEKDAY].find((one) => one.test(cell));
		if (shape === undefined || (shape === SPACED_NAME && countHeaderHits([cell]) > 0)) return false;
		return near.some((record) => shape.test(cleanCell(record?.[column])));
	});
}

/** 見出しを探すのは初めの方だけ。題・出力日・空行が上に付いていることがある */
const HEADER_SEARCH_ROWS = 20;

const filledCount = (record: readonly string[]) => record.filter((cell) => cleanCell(cell) !== "").length;
const isLastRow = (records: readonly string[][], row: number) => records.slice(row + 1).every(isBlankRecord);

function findHeader(records: readonly string[][], kind: ImportKind | undefined): number | null {
	let best: number | null = null;
	let bestHits = 0;
	for (let i = 0; i < Math.min(records.length, HEADER_SEARCH_ROWS); i += 1) {
		const cells = records[i].map(cleanCell).filter((cell) => cell !== "");
		if (cells.length === 0 || isDataRow(records, i)) continue;
		const hits = countHeaderHits(cells, kind);
		if (isRepeatedNearby(records, i) && !isClearlyHeader(records, i, hits, cells.length)) continue;
		// 上に同じくらい埋まった行があり、下に何も無いなら、見出しではなく最後の客
		if (i > 0 && isLastRow(records, i) && filledCount(records[i - 1]) * 2 > cells.length) continue;
		if (hits > bestHits && (hits >= 2 || hits * 2 >= cells.length)) {
			best = i;
			bestHits = hits;
		}
	}
	if (best !== null) return best;

	// 知らない言い方の見出し: 初めの行に «中身» が 1 つも無く、下の行の同じ列にはある
	const first = records.findIndex((record) => !isBlankRecord(record));
	if (first === -1 || isDataRow(records, first)) return null;
	const head = records[first].map(cleanCell);
	const below = records.slice(first + 1, first + 6);
	const hasDataBelow = head.some(
		(cell, column) => cell !== "" && below.some((record) => looksLikeData(cleanCell(record[column]))),
	);
	return hasDataBelow ? first : null;
}

/**
 * 列の数。1 行だけ欄が多いのは、住所などの中の区切り文字で割れたもの。列を増やさず、その行に印を付ける。
 * 見出しの無い列に、まとまった数の行が値を持っているときだけ列として数える。
 */
function tableWidth(headers: readonly string[], widths: ReadonlyMap<number, number>, rowCount: number): number {
	let named = headers.length;
	while (named > 0 && headers[named - 1] === "") named -= 1;
	let width = named;
	let reached = 0;
	for (const [candidate, count] of [...widths].sort(([a], [b]) => b - a)) {
		reached += count;
		if (candidate <= width) break;
		if (named === 0 || reached * 5 >= rowCount) {
			width = candidate;
			break;
		}
	}
	return width;
}

/** «合計» «合計 1,204 件» の欄。**言葉の後ろに数より多くのものがあれば合計ではない**（«計 太郎» という客がいる） */
const FOOTER_WORD =
	/^(?:合計|総計|総合計|小計|計|件数|総件数|合計件数|全件数?|以上|(?:grand)?\s?total|end|eof)(?:\s*:?\s*[¥\\]?[\d,.]+\s*(?:件|名|人|行|組|回|円|rows?)?)?$/i;
const FOOTER_NUMBER = /^[¥\\]?-?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?\s*(?:件|名|人|行|組|回|円|%)?$/;

/** 終わりの合計の行か。左の端が合計の言葉で、ほかの欄は数だけ（電話番号は数ではない） */
function isFooter(cells: readonly string[], width: number): boolean {
	const [word, ...others] = cells.map((cell) => nfkc(cleanCell(cell)).trim()).filter((cell) => cell !== "");
	if (word === undefined || !FOOTER_WORD.test(word)) return false;
	// 2 列の表の «計,3» は、«計» という名字の客かもしれない
	if (width <= 2 && word === "計") return false;
	return others.every((cell) => FOOTER_NUMBER.test(cell) && !/^0\d/.test(cell));
}

// ---------------------------------------------------------------------------
// 入口
// ---------------------------------------------------------------------------

export function readTable(input: Uint8Array | string, options: ReadOptions = {}): ReadResult {
	let text: string;
	let encoding: TableEncoding | null = null;
	let brokenChars = 0;
	if (typeof input === "string") {
		if (input.length > IMPORT_LIMITS.maxBytes) return { ok: false, reason: "too_large", actual: input.length };
		text = input.replace(/^\ufeff/, "").replace(/\u0000/g, "");
	} else {
		if (input.length > IMPORT_LIMITS.maxBytes) return { ok: false, reason: "too_large", actual: input.length };
		const typeError = fileTypeError(input);
		if (typeError) return { ok: false, reason: typeError };
		const decoded = decodeBytes(input, options.encoding);
		text = decoded.text;
		encoding = decoded.encoding;
		brokenChars = decoded.brokenChars;
		// 写真など、文字でないもの。読めない字か、文章に現れない制御文字が目立つ
		const controls = countOf(text.slice(0, 20_000), /[\u0001-\u0008\u000e-\u001f]/g);
		if (brokenChars + controls > 20 && brokenChars + controls > Math.min(text.length, 20_000) / 20)
			return { ok: false, reason: "not_text" };
	}
	if (text.trim() === "") return { ok: false, reason: "empty" };
	// 拡張子は表計算ソフトでも、中身が Web ページのままの書き出しがある
	if (/^\s*(?:<!doctype html|<html|<table|<\?xml)/i.test(text.slice(0, 500))) return { ok: false, reason: "html_file" };

	const delimiter = options.delimiter ?? detectDelimiter(text);
	const { records, unclosedQuoteRowNos } = parseDelimited(text, delimiter);

	const headerIndex =
		options.headerRowNo === undefined
			? findHeader(records, options.kind)
			: options.headerRowNo === null
				? null
				: Math.min(Math.max(options.headerRowNo - 1, 0), records.length - 1);

	const counts: TableCounts = {
		total: records.length,
		data: 0,
		header: headerIndex === null ? 0 : 1,
		before: 0,
		blank: 0,
		footer: 0,
		repeatedHeader: 0,
	};
	const headers = headerIndex === null ? [] : records[headerIndex].map((cell) => cleanCell(cell).replace(/\s+/g, " "));
	const headerLine = headers.join("\u0001");
	const rows: TableRow[] = [];
	const widths = new Map<number, number>();

	for (let i = 0; i < records.length; i += 1) {
		if (i === headerIndex) continue;
		const cells = records[i];
		if (isBlankRecord(cells)) {
			counts.blank += 1;
		} else if (headerIndex !== null && i < headerIndex) {
			counts.before += 1;
		} else if (
			headerIndex !== null &&
			cells[0].trim() === headers[0] &&
			cells.map((cell) => cleanCell(cell).replace(/\s+/g, " ")).join("\u0001") === headerLine
		) {
			counts.repeatedHeader += 1;
		} else {
			rows.push({ rowNo: i + 1, cells });
			let last = cells.length;
			while (last > 0 && cells[last - 1].trim() === "") last -= 1;
			widths.set(last, (widths.get(last) ?? 0) + 1);
		}
	}
	const width = tableWidth(headers, widths, rows.length);
	// 終わりの合計だけを外す。途中の «合計» は店が入れた値かもしれないので残す
	while (rows.length > 0 && isFooter(rows[rows.length - 1].cells, width)) {
		rows.pop();
		counts.footer += 1;
	}
	counts.data = rows.length;

	if (rows.length === 0) return { ok: false, reason: "no_data" };
	if (rows.length > IMPORT_LIMITS.maxRows) return { ok: false, reason: "too_many_rows", actual: rows.length };
	if (width > IMPORT_LIMITS.maxColumns) return { ok: false, reason: "too_many_columns", actual: width };

	return {
		ok: true,
		table: {
			encoding,
			delimiter,
			headers: Array.from({ length: width }, (_, i) => headers[i] ?? ""),
			headerRowNo: headerIndex === null ? null : headerIndex + 1,
			rows,
			counts,
			unclosedQuoteRowNos,
			brokenChars,
		},
	};
}

/** 同じ見出しのファイルか。前に決めた列の当てはめを使い回すための印 */
export function headerSignature(headers: readonly string[]): string {
	return headers.map((header) => headerKeys(header).full).join("|");
}
