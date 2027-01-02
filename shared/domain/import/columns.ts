/**
 * #2194 «この列は電話番号» を当てる。規則で下書きし、AI が手伝い、店が決める。
 *
 * 【設計】
 * - 見出しの言葉と、中身の形の両方で確かめる。見出しが «電話番号» でも中身が日付なら、確度を下げて印を付ける。
 * - **AI には客の情報を渡さない。** 渡すのは列の名前と、文字を種類だけに置き換えた見本（`漢漢 漢漢`・
 *   `000-0000-0000`）。見出しが無いファイルでは 1 行目が客の情報なので、列の名前も置き換える。
 * - AI の答えは下書きにすぎない。知らない項目・範囲の外の列・重なりは捨てる。
 */
import { cutText } from "../storableText";
import { parseCount, parseFlag, parseParty, parsePrice, readTaxMark } from "./amounts";
import { parseDate, parseDays, parseTime, parseTimeRanges } from "./dateTime";
import {
	IMPORT_FIELDS,
	IMPORT_KINDS,
	REQUIRED_FIELDS,
	REQUIRED_PAIRS,
	countHeaderHits,
	isKnownHeader,
	vocabularyOf,
	type ContentShape,
	type FieldDefinition,
	type ImportKind,
} from "./fields";
import { parseEmails, parseKana } from "./person";
import { parsePhones } from "./phone";
import { headerSignature, looksLikeData, type ImportTable } from "./read";
import { parseStatus } from "./status";
import { cleanCell, headerKeys, isBlankWord, nfkc } from "./text";

export type ColumnBasis =
	/** 見出しの言葉 */
	| "header"
	/** 中身の形だけ */
	| "content"
	/** 前に同じ見出しのファイルで店が決めた */
	| "saved"
	| "ai"
	/** 店がいま選んだ */
	| "store";

export type ColumnGuess = {
	index: number;
	header: string;
	/** 取り込まない列は null */
	field: string | null;
	/** 0〜1。0.9 以上はそのまま、それより下は «確かめてください» を出す目安 */
	confidence: number;
	basis: ColumnBasis | null;
	/** 見出しと中身が食い違っている（«電話番号» の列に日付が入っている など） */
	isSuspicious: boolean;
	/** 値の入っている行の割合。使わない列なのに値が多ければ、店に «捨てます» を見せる */
	filledRatio: number;
};

/** 中身を見る行の数。5 万行の全部を見なくても形は分かる */
const SAMPLE_ROWS = 200;

function sampleColumn(table: ImportTable, index: number): string[] {
	const values: string[] = [];
	const step = Math.max(1, Math.floor(table.rows.length / (SAMPLE_ROWS * 2)));
	for (let i = 0; i < table.rows.length && values.length < SAMPLE_ROWS; i += step) {
		const value = cleanCell(table.rows[i].cells[index]);
		if (value !== "" && !isBlankWord(value)) values.push(value);
	}
	return values;
}

function filledRatio(table: ImportTable, index: number): number {
	let filled = 0;
	for (const row of table.rows) if ((row.cells[index] ?? "").trim() !== "") filled += 1;
	return table.rows.length === 0 ? 0 : filled / table.rows.length;
}

const ANY_DAY = { purpose: "any", today: "2026-01-01" } as const;
const SHAPES: Readonly<Record<ContentShape, (value: string) => boolean>> = {
	phone: (value) => parsePhones(value).phones.length > 0,
	email: (value) => parseEmails(value).emails.length > 0,
	kana: (value) => /^[\u3041-\u309f\u30a1-\u30ff\uff66-\uff9f\s・]+$/.test(value) && parseKana(value).kana !== null,
	name: (value) => /^[\u3041-\u9fff\uf900-\ufaff々a-z\s・.()（）]{2,20}$/i.test(value) && !/\d/.test(value),
	// 人数や回数の «5» を日付と読まないよう、区切りか 5 桁以上を求める
	date: (value) => /[-/.年月]|^\d{5,8}(?:\.\d+)?$/.test(nfkc(value)) && parseDate(value, ANY_DAY).issue === null,
	date_time: (value) => {
		const parsed = parseDate(value, ANY_DAY);
		return parsed.issue === null && parsed.minute !== null;
	},
	time: (value) => /[:時]|^0?\.\d+$|^\d{3,4}$/.test(nfkc(value)) && parseTime(value).minute !== null,
	party: (value) => {
		const { party } = parseParty(value);
		return party !== null && party <= 200;
	},
	number: (value) => parseCount(value).value !== null,
	price: (value) => {
		const price = parsePrice(value);
		return price.amount !== null || price.issue === "price_on_request" || price.issue === "price_multiple";
	},
	flag: (value) => parseFlag(value).value !== null,
	status: (value) => parseStatus(value).status !== null,
	tax: (value) => (readTaxMark(value) !== null && !/\d/.test(value)) || parseFlag(value).value !== null,
	day: (value) => parseDays(value).issue === null,
	time_range: (value) => {
		const ranges = parseTimeRanges(value);
		return ranges.slots.length > 0 || ranges.isClosed;
	},
};

const shareOf = (values: readonly string[], shape: ContentShape) =>
	values.length === 0 ? null : values.filter(SHAPES[shape]).length / values.length;

/** 中身だけで当てるときの確度。形がはっきりしているものほど高い */
const CONTENT_CONFIDENCE: Partial<Record<ContentShape, number>> = {
	email: 0.85,
	phone: 0.8,
	time_range: 0.75,
	day: 0.7,
	kana: 0.65,
	date_time: 0.65,
	date: 0.6,
	time: 0.6,
	price: 0.45,
	name: 0.45,
	party: 0.4,
};

type HeaderHit = {
	score: number;
	/** 何番目の言葉に当たったか。同じ項目に 2 つの列が当たったときに、はっきり言っている方を取る */
	rank: number;
};
const NO_HIT: HeaderHit = { score: 0, rank: Infinity };

function headerScore(definition: FieldDefinition, words: ReadonlyMap<string, number>, header: string): HeaderHit {
	const { full, bare, inner } = headerKeys(header);
	if (full === "") return NO_HIT;
	const whole = words.get(full);
	if (whole !== undefined) return { score: 1, rank: whole };
	// «お名前（セイ）» の括弧を捨てて «お名前» と読まない。括弧の中が別の項目を指しているときは当てない
	const outer = bare === "" || definition.avoid?.test(inner) ? undefined : words.get(bare);
	if (outer !== undefined) return { score: 0.95, rank: outer };
	const text = nfkc(header).toLowerCase();
	return definition.pattern?.test(text) && !definition.avoid?.test(text) ? { score: 0.7, rank: Infinity } : NO_HIT;
}

/** «来店日»。この列があれば、«予約日» «予約日時» は申し込んだ日 */
const VISIT_DATE = /(?:来店|利用|入店|visit).*(?:日|date)/;
const NOT_THIS_VISIT = /前回|最終|最後|最新|直近|初|回数|曜日/;
const BOOKING_DATE = /(?:予約|booking|reservation).*(?:日|date)/;

function isBookingDate(header: string, headers: readonly string[]): boolean {
	const text = nfkc(header).toLowerCase();
	const isVisit = (one: string) => VISIT_DATE.test(one) && !NOT_THIS_VISIT.test(one);
	return BOOKING_DATE.test(text) && !isVisit(text) && headers.some((one) => isVisit(nfkc(one).toLowerCase()));
}

const isMenuColumn = ({ field }: { field: FieldDefinition }) => field.id === "serving_slots";

export function guessColumns(table: ImportTable, kind: ImportKind, saved?: ColumnMap | null): readonly ColumnGuess[] {
	const reused = saved && saved.kind === kind && saved.signature === headerSignature(table.headers) ? saved : null;
	const vocabulary = vocabularyOf(kind);
	const samples = table.headers.map((_, index) => sampleColumn(table, index));
	const shares = new Map<string, number | null>();
	const share = (index: number, shape: ContentShape) => {
		const id = `${index}|${shape}`;
		if (!shares.has(id)) shares.set(id, shareOf(samples[index], shape));
		return shares.get(id) ?? null;
	};

	type Candidate = {
		index: number;
		order: number;
		rank: number;
		field: FieldDefinition;
		score: number;
		basis: ColumnBasis;
		isSuspicious: boolean;
	};
	const candidates: Candidate[] = [];
	table.headers.forEach((header, index) => {
		let best = 0;
		const isBooked = isBookingDate(header, table.headers);
		vocabulary.forEach(({ definition, words }, order) => {
			const { score: byHeader, rank } = headerScore(definition, words, header);
			best = Math.max(best, byHeader);
			if (byHeader === 0) return;
			if (isBooked && (definition.id === "date" || definition.id === "date_time")) return;
			const fit = definition.shape ? share(index, definition.shape) : null;
			const isSuspicious = fit !== null && fit < 0.3;
			// «税抜» と «税込» の 2 列があれば、客に見せる税込の方を値段にする
			const bonus = definition.id === "price" && readTaxMark(header) === "included" ? 0.01 : 0;
			const score = byHeader - (isSuspicious ? 0.45 : 0) + bonus;
			candidates.push({ index, order, rank, field: definition, score, basis: "header", isSuspicious });
		});
		// «生年月日» を予約の «日付» に当てないよう、ほかの種類の見出しだと分かる列は中身だけで当てない
		if (best > 0 || countHeaderHits([header]) > 0) return;
		vocabulary.forEach(({ definition }, order) => {
			if (!definition.isGuessableByContent || !definition.shape) return;
			const fit = share(index, definition.shape);
			if (fit === null || fit < 0.8) return;
			const score = (CONTENT_CONFIDENCE[definition.shape] ?? 0.4) * fit;
			candidates.push({
				index,
				order,
				rank: Infinity,
				field: definition,
				score,
				basis: "content",
				isSuspicious: false,
			});
		});
	});
	// 点の高い組から決める。同じ点なら一覧の上の項目、同じ項目なら «はっきり言っている» 言葉の列、左の列の順
	const rankOf = ({ rank }: Candidate) => Math.min(rank, 9999);
	candidates.sort((a, b) => b.score - a.score || a.order - b.order || rankOf(a) - rankOf(b) || a.index - b.index);
	const byColumn = new Map<number, Candidate>();
	const usedFields = new Set<string>();
	for (const candidate of candidates) {
		if (byColumn.has(candidate.index) || (usedFields.has(candidate.field.id) && !candidate.field.isRepeatable))
			continue;
		byColumn.set(candidate.index, candidate);
		usedFields.add(candidate.field.id);
	}
	// «メニュー,価格» の 2 列だけの表。料理名の列がほかに無いなら、«メニュー» は «ランチ» «ディナー» ではなく料理の名前
	const nameField = vocabulary.find(({ definition }) => definition.id === "name")?.definition;
	const menu = kind === "menus" && !usedFields.has("name") ? [...byColumn.values()].find(isMenuColumn) : undefined;
	if (menu && nameField) byColumn.set(menu.index, { ...menu, field: nameField, score: Math.min(menu.score, 0.85) });
	const guesses = table.headers.map((header, index): ColumnGuess => {
		const found = byColumn.get(index);
		return {
			index,
			header,
			field: found?.field.id ?? null,
			confidence: found ? Math.min(1, Math.round(found.score * 100) / 100) : 0,
			basis: found?.basis ?? null,
			isSuspicious: found?.isSuspicious ?? false,
			filledRatio: filledRatio(table, index),
		};
	});
	if (!reused) return guesses;
	return guesses.map((guess) => {
		const column = reused.columns.find(({ index }) => index === guess.index);
		return column ? { ...guess, field: column.field, confidence: 1, basis: "saved" } : guess;
	});
}

/** 足りない項目の組。空なら取り込める。`[["date","date_time"]]` は «日付か予約日時のどちらかが要る» */
export function missingFields(
	kind: ImportKind,
	columns: readonly { field: string | null }[],
): readonly (readonly string[])[] {
	const used = new Set(columns.map(({ field }) => field));
	return [
		...REQUIRED_FIELDS[kind].filter((group) => !group.some((field) => used.has(field))),
		...(REQUIRED_PAIRS[kind] ?? [])
			.filter(([one, other]) => used.has(one) && !used.has(other))
			.map(([, other]) => [other]),
	];
}

/** ほかの種類のファイルを間違えて上げていないか。見出しの言葉がいちばん多く当たる種類を返す */
export function guessKind(table: ImportTable): ImportKind | null {
	let best: ImportKind | null = null;
	let bestScore = 0;
	for (const kind of IMPORT_KINDS) {
		if (kind === "past_reservations") continue;
		const guesses = guessColumns(table, kind).filter(({ field, confidence }) => field !== null && confidence >= 0.7);
		const score = guesses.length - missingFields(kind, guesses).length * 2;
		if (score > bestScore) {
			best = kind;
			bestScore = score;
		}
	}
	return best;
}

// ---------------------------------------------------------------------------
// 決めた当てはめ（import_jobs.column_map に入れる形）
// ---------------------------------------------------------------------------

export type ColumnMap = {
	version: 1;
	kind: ImportKind;
	/** 同じ見出しのファイルかを確かめる印 */
	signature: string;
	columns: readonly { index: number; header: string; field: string | null }[];
};

export function toColumnMap(
	table: ImportTable,
	kind: ImportKind,
	columns: readonly { index: number; field: string | null }[],
): ColumnMap {
	const known = new Map(IMPORT_FIELDS[kind].map((field) => [field.id, field]));
	const used = new Set<string>();
	const chosen = new Map(columns.map(({ index, field }) => [index, field]));
	return {
		version: 1,
		kind,
		signature: headerSignature(table.headers),
		columns: table.headers.map((header, index) => {
			const field = chosen.get(index) ?? null;
			const definition = field === null ? undefined : known.get(field);
			if (!definition || (used.has(definition.id) && !definition.isRepeatable)) return { index, header, field: null };
			used.add(definition.id);
			return { index, header, field: definition.id };
		}),
	};
}

// ---------------------------------------------------------------------------
// AI に渡すもの・もらうもの
// ---------------------------------------------------------------------------

/** そのまま見せてよい言葉。人の名前には使われない */
const SAFE_WORDS =
	/平成(?=[\d元])|昭和(?=[\d元])|令和(?=[\d元])|大正(?=[\d元])|税込|税抜|税別|午前(?=\d)|午後(?=\d)|大人(?=\d)|子供(?=\d)|株式会社|有限会社|(?:月|火|水|木|金|土|日)曜日?|時価/g;
const SAFE_CELLS = new Set(
	(
		"確定,予約確定,仮予約,キャンセル,取消,無断キャンセル,来店,来店済,来店済み,会計済,会計済み,退店,電話,ネット,web,店頭,月,火,水,木,金,土,日,祝,平日,土日,土日祝," +
		"○,〇,×,有,無,あり,なし,可,不可,はい,いいえ,yes,no,true,false,男性,女性,男,女,税込,税抜,税別,ランチ,ディナー,ドリンク,休,定休日"
	).split(","),
);
const isSafeCell = (value: string) => SAFE_CELLS.has(nfkc(value).trim().toLowerCase());
const UNITS = /^(?:年|月|日|時|分|円|名|人|歳|回)/;

/**
 * 文字を種類だけに置き換える。«見本 花子» → «漢漢 漢漢»、«090-0000-0001» → «000-0000-0000»。
 * `isCategory` は «決まった言葉だけの列»（状態・曜日）と分かっているときだけ true にする。
 * 名字の «金» «土» は曜日と同じ字なので、1 つの欄だけを見て通してはいけない
 */
export function maskValue(raw: string, isCategory = false): string {
	const text = nfkc(raw).trim();
	if (isCategory && isSafeCell(text)) return text;
	let out = "";
	let rest = text;
	while (rest !== "" && out.length < 24) {
		SAFE_WORDS.lastIndex = 0;
		const safe = SAFE_WORDS.exec(rest);
		if (safe && safe.index === 0) {
			out += safe[0];
			rest = rest.slice(safe[0].length);
			continue;
		}
		const char = String.fromCodePoint(rest.codePointAt(0) as number);
		rest = rest.slice(char.length);
		if (/\d/.test(char)) out += "0";
		else if (/0$/.test(out) && UNITS.test(char)) out += char;
		else if (/[a-z]/.test(char)) out += "a";
		else if (/[A-Z]/.test(char)) out += "A";
		else if (/[\u3041-\u309f]/.test(char)) out += "あ";
		else if (/[\u30a1-\u30ff]/.test(char)) out += "ア";
		else if (/[ \-/:.,()@+¥%~、。・]/.test(char)) out += char;
		else if (/\s/.test(char)) out += " ";
		else out += "漢";
	}
	return rest === "" ? out : `${out}…`;
}

export type AiColumnRequest = {
	kind: ImportKind;
	fields: readonly { id: string; label: string }[];
	columns: readonly {
		index: number;
		/** 列の名前。見出しの行が無い・中身が混じっている疑いがあるときは置き換えたもの */
		header: string;
		/** よく出る形を 3 つまで。客の情報は入っていない */
		samples: readonly string[];
		filledRatio: number;
	}[];
};

/** 見出しだと思った言葉が、すぐ下の行にも並んでいる（«電話» «コース» «VIP»）。その行は見出しではなく中身 */
function isRepeatedBelow(table: ImportTable, header: string, index: number): boolean {
	if (header.trim() === "") return false;
	const values = sampleColumn(table, index).map((value) => nfkc(value).trim());
	return values.length > 0 && values.filter((value) => value === nfkc(header).trim()).length * 2 >= values.length;
}

/**
 * 知らない言葉の見出しが、その列の中身と同じ形をしているか。行の全部が見出しらしく見えても、
 * 1 つの欄だけが人の名前ということがある。**1 列ずつ確かめ、疑わしいものは伏せる**
 */
function looksLikeContent(header: string, values: readonly string[]): boolean {
	if (header === "" || isKnownHeader(header)) return false;
	const shape = maskValue(header);
	if (values.some((value) => maskValue(value) === shape)) return true;
	if (/^[\u3041-\u9fff々]{1,5}[\s\u3000]+[\u3041-\u9fff々]{1,5}$/.test(header.trim())) return true;
	return (["name", "kana", "phone", "email", "date"] as const).some(
		(one) => SHAPES[one](header) && (shareOf(values, one) ?? 0) >= 0.5,
	);
}

/** AI に «どの列が何か» を聞くための材料。**この関数の返り値だけを渡す** */
export function buildAiColumnRequest(table: ImportTable, kind: ImportKind): AiColumnRequest {
	// 店が «1 行目は見出し» と指定しても、中身は客の情報かもしれない。知っている言葉が少なければ信じない
	const named = table.headers.filter((header) => header !== "");
	const hits = countHeaderHits(named);
	const isTrusted =
		table.headerRowNo !== null &&
		!named.some(looksLikeData) &&
		(hits >= 3 || hits * 2 >= named.length) &&
		!table.headers.some((header, index) => isRepeatedBelow(table, header, index));
	return {
		kind,
		fields: IMPORT_FIELDS[kind].map(({ id, label }) => ({ id, label })),
		columns: table.headers.map((header, index) => {
			const shapes = new Map<string, number>();
			const values = sampleColumn(table, index);
			// 名字の «金» だけが並ぶ列を、曜日の列と取り違えない
			const isOneDay = values.every((value) => value === values[0]) && /^[月火水木金土日]$/.test(values[0] ?? "");
			const isCategory = values.length >= 5 && !isOneDay && values.filter(isSafeCell).length >= values.length * 0.8;
			for (const value of values) {
				const shape = maskValue(value, isCategory);
				shapes.set(shape, (shapes.get(shape) ?? 0) + 1);
			}
			return {
				index,
				header: isTrusted && !looksLikeContent(header, values) ? cutText(header, 40) : maskValue(header),
				samples: [...shapes]
					.sort(([, a], [, b]) => b - a)
					.slice(0, 3)
					.map(([shape]) => shape),
				filledRatio: Math.round(filledRatio(table, index) * 100) / 100,
			};
		}),
	};
}

/**
 * AI の答えを下書きに重ねる。規則がはっきり当てた列（0.9 以上）は変えない。
 * 答えの形は信用しない（知らない項目・範囲の外・重なりは無視する）。
 */
export function applyAiColumns(
	guesses: readonly ColumnGuess[],
	kind: ImportKind,
	answer: readonly { index: number; field: string | null; confidence?: number }[],
): readonly ColumnGuess[] {
	const known = new Map(IMPORT_FIELDS[kind].map((field) => [field.id, field]));
	const isFixed = (guess: ColumnGuess) => guess.field !== null && guess.confidence >= 0.9;
	const used = new Set(guesses.filter(isFixed).map(({ field }) => field as string));
	const answers = new Map<number, { field: string; confidence: number }>();
	for (const { index, field, confidence } of answer) {
		const definition = field === null ? undefined : known.get(field);
		const target = guesses[index];
		if (!definition || !target || isFixed(target) || answers.has(index)) continue;
		if (used.has(definition.id) && !definition.isRepeatable) continue;
		used.add(definition.id);
		const given = typeof confidence === "number" && confidence >= 0 && confidence <= 1 ? confidence : 0.7;
		// AI が自信満々でも、店に «確かめてください» を出す高さに抑える
		answers.set(index, { field: definition.id, confidence: Math.min(given, 0.85) });
	}
	return guesses.map((guess) => {
		const found = answers.get(guess.index);
		if (found) return { ...guess, ...found, basis: "ai", isSuspicious: false };
		// AI が同じ項目を別の列に当てたら、規則の弱い当て推量の方を引っ込める
		const isTaken =
			guess.field !== null && !isFixed(guess) && used.has(guess.field) && !known.get(guess.field)?.isRepeatable;
		return isTaken ? { ...guess, field: null, confidence: 0, basis: null, isSuspicious: false } : guess;
	});
}
