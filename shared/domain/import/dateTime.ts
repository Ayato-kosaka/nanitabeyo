/**
 * #2194 取り込みの日付・時刻・長さ。
 *
 * 【設計】
 * - 和暦・表計算ソフトの通し番号・月日だけ・2 桁の年まで読む。ただし **1 通りに決まらないものは決めない。**
 *   当てた値には印（check）を付け、当てようが無いものは値を入れずに店へ返す。
 * - «いま» は知らない。今日の日付は呼ぶ側が渡す（年の無い日付と、2 桁の年を決めるのに要る）。
 */
import { toServiceTime } from "../serviceDate";
import type { NoteCode } from "./notes";
import { isBlankWord, nfkc, replaceKanjiNumbers } from "./text";

export type DateOrder = "mdy" | "dmy";
export type DateOptions = {
	/** 何の日付か。年を補う向きと、あり得ない日付の判断に使う */
	purpose: "birthday" | "past" | "future" | "any";
	/** 店の今日。`2026-12-24` */
	today: string;
	/** `1/2/2026` をどちらで読むか。列全体から inferDateOrder で決めて渡す */
	order?: DateOrder | null;
	timeZone?: string;
};
export type DateResult = {
	date: string | null;
	/** 同じ欄に時刻も書いてあったとき（0:00 は «時刻なし» とみなす） */
	minute: number | null;
	/** «18:00〜20:00» と終わりまで書いてあったとき。翌日にまたぐと 1440 を超える */
	endMinute: number | null;
	/** 年か日が欠けていて日付にできないが、意味は読めたもの。メモに残す */
	partial: string | null;
	fixes: readonly NoteCode[];
	/** 当て推量が入っているので、見てもらう */
	guesses: readonly NoteCode[];
	issue: NoteCode | null;
};

const pad = (n: number, width = 2) => String(n).padStart(width, "0");

/** 暦にある日なら `YYYY-MM-DD` */
export function toDate(year: number, month: number, day: number): string | null {
	if (year < 1 || year > 9999 || month < 1 || month > 12 || day < 1 || day > 31) return null;
	const date = new Date(Date.UTC(year, month - 1, day));
	return date.getUTCMonth() === month - 1 ? `${pad(year, 4)}-${pad(month)}-${pad(day)}` : null;
}

const ERAS: Readonly<Record<string, number>> = {
	明治: 1867,
	大正: 1911,
	昭和: 1925,
	平成: 1988,
	令和: 2018,
	明: 1867,
	大: 1911,
	昭: 1925,
	平: 1988,
	令: 2018,
	m: 1867,
	t: 1911,
	s: 1925,
	h: 1988,
	r: 2018,
};
const ERA_DATE =
	/^(明治|大正|昭和|平成|令和|[明大昭平令]|[mtshr])\s*\.?\s*(\d{1,2}|元)\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})\s*日?$/i;
const ERA_COMPACT = /^([mtshr])(\d{2})(\d{2})(\d{2})$/i;

const MONTHS = "jan,feb,mar,apr,may,jun,jul,aug,sep,oct,nov,dec".split(",");
const monthOf = (word: string) => MONTHS.indexOf(word.slice(0, 3).toLowerCase()) + 1;

const DAY_MS = 86_400_000;
/** 表計算ソフトの 1 = 1900-01-01。1900 年をうるう年と数える誤りごと引き継がれているので、起点は 1899-12-30 */
const SERIAL_EPOCH = Date.UTC(1899, 11, 30);
/** 1927-05-18〜2099-12-31。これより小さい数は «年» や «回数» と区別が付かない */
const SERIAL_MIN = 10_000;
const SERIAL_MAX = 73_050;

function fromSerial(serial: number): { date: string; minute: number } {
	const totalMinutes = Math.round(serial * 1440);
	const days = Math.floor(totalMinutes / 1440);
	return {
		date: new Date(SERIAL_EPOCH + days * DAY_MS).toISOString().slice(0, 10),
		minute: totalMinutes - days * 1440,
	};
}

const daysBetween = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b)) / DAY_MS;

/** 年の無い月日に、いちばん自然な年を付ける */
function nearestYear(month: number, day: number, options: DateOptions): string | null {
	const year = Number(options.today.slice(0, 4));
	const candidates = [year - 1, year, year + 1]
		.map((y) => toDate(y, month, day))
		.filter((d): d is string => d !== null);
	if (options.purpose === "past") return candidates.filter((d) => d <= options.today).pop() ?? null;
	if (options.purpose === "future") return candidates.find((d) => d >= options.today) ?? null;
	return candidates.sort((a, b) => daysBetween(a, options.today) - daysBetween(b, options.today))[0] ?? null;
}

const SLASHED_LONG_YEAR = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})(?!\d)/;

/** 列の全部の値から «月/日/年» か «日/月/年» かを決める。決め手が無ければ null */
export function inferDateOrder(values: Iterable<string>): DateOrder | null {
	for (const value of values) {
		const matched = SLASHED_LONG_YEAR.exec(nfkc(value).trim());
		if (!matched) continue;
		if (Number(matched[1]) > 12) return "dmy";
		if (Number(matched[2]) > 12) return "mdy";
	}
	return null;
}

/** 日付の部分と時刻の部分に分ける */
function splitTime(text: string): [string, string] {
	const compact = /^((?:19|20)\d{6}) ?(\d{4})(?:\d{2})?$/.exec(text);
	if (compact) return [compact[1], compact[2]];
	if (/^\d+(?:\.\d+)?$/.test(text)) return [text, ""];
	const matched =
		/^(.*?(?:\d{4}|\d日|[-/.]\d{1,2}|\d{8}))(?:t|\s+|(?=午|翌|深夜|am|pm))((?:午前|午後|翌日?|深夜|[ap]\.?m\.?)?\s*\d{1,2}\s*(?:[:時]|[ap]\.?m).*)$/i.exec(
			text,
		) ?? /^(.*\d日)(\d{1,2}[:時].*)$/.exec(text);
	return matched ? [matched[1].trim(), matched[2].trim()] : [text, ""];
}

export function parseDate(raw: string, options: DateOptions): DateResult {
	const none: DateResult = {
		date: null,
		minute: null,
		endMinute: null,
		partial: null,
		fixes: [],
		guesses: [],
		issue: null,
	};
	let text = nfkc(raw).replace(/\s+/g, " ").trim().replace(/^'/, "");
	if (isBlankWord(text) || /^(?:0{4}[-/]0{1,2}[-/]0{1,2}|1900[-/]0?1[-/]0{1,2}|1899[-/]12[-/]3\d)(?:\s.*)?$/.test(text))
		return none;
	const invalid: DateResult = { ...none, issue: "date_invalid" };

	// 時差つきの書き方は «その瞬間» なので、店の日付に直す
	if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}.*(?:Z|[+-]\d{2}:?\d{2})$/i.test(text)) {
		const instant = new Date(text.replace(/([+-]\d{2})(\d{2})$/, "$1:$2"));
		if (Number.isNaN(instant.getTime())) return invalid;
		const local = toServiceTime(instant, options.timeZone ?? "Asia/Tokyo", 24);
		return finish(local.serviceDate, local.minute, [], [], options);
	}
	text = replaceKanjiNumbers(text)
		// «(木)» «(木曜日)» «(平成2年)» «Thu,» «生まれ»
		.replace(/[([][^)\]]*[)\]]/g, " ")
		.replace(/[日月火水木金土]曜日?/g, " ")
		// «12/31 木» «12月31日 木»
		.replace(/(日|[-/.]\d{1,2})\s*[日月火水木金土](?=\s|$)/g, "$1")
		.replace(/^(?:mon|tue|wed|thu|fri|sat|sun)[a-z]*,?\s+/i, "")
		.replace(/(?:生まれ|生)$/, "")
		.replace(/^(\d{8})\.0+$/, "$1")
		.replace(/\s+/g, " ")
		.trim();
	const [datePart, timePart] = splitTime(text);
	const day = datePart.replace(/\s*([-/.年月])\s*/g, "$1").trim();
	let minute: number | null = null;
	let endMinute: number | null = null;
	if (timePart) {
		const time = parseTime(timePart);
		const [slot] = time.issue ? parseTimeRanges(timePart).slots : [];
		if (time.issue && !slot) return { ...invalid, issue: "time_invalid" };
		minute = slot?.startMinute ?? time.minute;
		endMinute = slot?.endMinute ?? null;
	}
	const ok = (date: string | null, fixes: NoteCode[] = [], guesses: NoteCode[] = []) =>
		date === null ? invalid : { ...finish(date, minute, fixes, guesses, options), endMinute };

	let m =
		/^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?$/.exec(day) ?? /^((?:18|19|20|21)\d{2})(\d{2})(\d{2})$/.exec(day);
	if (m) return ok(toDate(Number(m[1]), Number(m[2]), Number(m[3])));

	m = ERA_DATE.exec(day) ?? ERA_COMPACT.exec(day);
	if (m) {
		const year = ERAS[m[1].toLowerCase()] + (m[2] === "元" ? 1 : Number(m[2]));
		return ok(toDate(year, Number(m[3]), Number(m[4])), ["date_era"]);
	}

	m = SLASHED_LONG_YEAR.exec(day);
	if (m && m[0] === day) {
		const [first, second, year] = [Number(m[1]), Number(m[2]), Number(m[3])];
		const isCertain = first > 12 || second > 12 || first === second || Boolean(options.order);
		const isDayFirst = first > 12 || (second <= 12 && options.order === "dmy");
		const date = isDayFirst ? toDate(year, second, first) : toDate(year, first, second);
		return ok(date, [], isCertain ? [] : ["date_order_guessed"]);
	}

	m = /^([a-z]{3,9})\.? (\d{1,2})(?:st|nd|rd|th)?,? (\d{4})$/i.exec(day);
	if (m && monthOf(m[1])) return ok(toDate(Number(m[3]), monthOf(m[1]), Number(m[2])));
	m = /^(\d{1,2})(?:st|nd|rd|th)?[- ]([a-z]{3,9})\.?[-, ]+(\d{4}|\d{2})$/i.exec(day);
	if (m && monthOf(m[2])) {
		if (m[3].length === 4) return ok(toDate(Number(m[3]), monthOf(m[2]), Number(m[1])));
		return ok(toDate(expandYear(Number(m[3]), options), monthOf(m[2]), Number(m[1])), [], ["date_year_guessed"]);
	}

	m = /^(\d{1,2})[-/.年](\d{1,2})[-/.月](\d{1,2})日?$/.exec(day);
	if (m) {
		const [short, month, date] = [Number(m[1]), Number(m[2]), Number(m[3])];
		// «8/4/1» は令和 8 年とも 2008 年とも読める。予約なら近い方、誕生日なら決めない
		if (options.purpose === "birthday" && m[1].length === 1) return invalid;
		return ok(toDate(expandYear(short, options), month, date), [], ["date_year_guessed"]);
	}

	m = /^(\d{1,2})[-/.月](\d{1,2})日?$/.exec(day);
	if (m) {
		const [month, date] = [Number(m[1]), Number(m[2])];
		// うるう日も «月日» としては正しい
		if (toDate(2024, month, date) === null) return invalid;
		if (options.purpose === "birthday") return { ...none, partial: `${month}/${date}`, issue: "date_no_year" };
		return ok(nearestYear(month, date, options), [], ["date_no_year"]);
	}
	if (/^(?:\d{4}(?:年|[-/.年]\d{1,2}月?)?|(?:昭和|平成|令和)(?:\d{1,2}|元)年(?:\d{1,2}月?)?)$/.test(day))
		return { ...none, partial: day, issue: "date_partial" };

	if (/^\d{5}(?:\.\d+)?$/.test(day)) {
		const serial = Number(day);
		if (serial >= SERIAL_MIN && serial < SERIAL_MAX) {
			const found = fromSerial(serial);
			minute = found.minute === 0 ? null : found.minute;
			return ok(found.date, ["date_serial"]);
		}
	}
	return invalid;
}

/** 2 桁の年。予約は «今日に近い方の西暦か令和»、誕生日は «まだ来ていない年なら 1900 年代» */
function expandYear(short: number, options: DateOptions): number {
	const now = Number(options.today.slice(0, 4));
	if (options.purpose === "birthday") return 2000 + short > now ? 1900 + short : 2000 + short;
	const [western, reiwa] = [2000 + short, 2018 + short];
	return Math.abs(western - now) <= Math.abs(reiwa - now) ? western : reiwa;
}

function finish(
	date: string,
	minute: number | null,
	fixes: readonly NoteCode[],
	guesses: readonly NoteCode[],
	options: DateOptions,
): DateResult {
	const result: DateResult = {
		date,
		// 日付だけの欄を «日時» で書き出すソフトは、必ず 0:00 を付ける
		minute: minute === 0 ? null : minute,
		endMinute: null,
		partial: null,
		fixes,
		guesses,
		issue: null,
	};
	if (options.purpose === "birthday") {
		if (date > options.today) return { ...result, date: null, issue: "date_future" };
		if (date <= "1900-01-01") return { ...result, date: null, issue: "date_too_old" };
	}
	return result;
}

export type TimeResult = { minute: number | null; fixes: readonly NoteCode[]; issue: NoteCode | null };

/** 0:00 からの分。翌日にまたぐ書き方（25:30・翌1:30）は 1440 を超える */
export function parseTime(raw: string): TimeResult {
	const none: TimeResult = { minute: null, fixes: [], issue: null };
	let text = replaceKanjiNumbers(nfkc(raw))
		.toLowerCase()
		.replace(/\s+/g, "")
		.replace(/;/g, ":")
		// 時刻だけの欄を «日時» で書き出すと、表計算ソフトの起点の日付が付く
		.replace(/^(?:1899|1900)[-/]\d{1,2}[-/]\d{1,2}t?/, "")
		.replace(/(?:~|〜|から|頃|ごろ|スタート|開始|入店)$/, "");
	if (isBlankWord(text)) return none;
	const invalid: TimeResult = { ...none, issue: "time_invalid" };
	if (text === "正午") return { ...none, minute: 720 };
	// 表計算ソフトの時刻（1 日を 1 とした小数）。25 時は 1.0416… になる
	if (/^(?:0?\.\d+|1\.\d{3,})$/.test(text)) {
		const minute = Math.round(Number(text) * 1440);
		return minute <= 2160 ? { minute, fixes: ["time_serial"], issue: null } : invalid;
	}

	const nextDay = /^(?:翌[日朝]?|深夜)/.test(text);
	text = text.replace(/^(?:翌[日朝]?|深夜|早朝)/, "");
	const half = /^(?:午後|夜|夕方|昼|pm|p\.m\.)|(?:pm|p\.m\.?)$/.exec(text)?.[0];
	const isMorning = /^(?:午前|朝|am|a\.m\.)|(?:am|a\.m\.?)$/.test(text);
	text = text.replace(/^(?:午前|午後|夜|夕方|昼|朝|am|pm|a\.m\.|p\.m\.)|(?:am|pm|a\.m\.?|p\.m\.?)$/g, "");
	const shift = (hour: number) => {
		if (isMorning) return hour === 12 ? 0 : hour;
		if (!half || hour >= 12) return hour;
		return half === "昼" && hour >= 10 ? hour : hour + 12;
	};

	const ok = (hour: number, minute: number): TimeResult => {
		const total = hour * 60 + minute + (nextDay && hour < 12 ? 1440 : 0);
		return minute < 60 && total <= 2160 ? { minute: total, fixes: [], issue: null } : invalid;
	};

	// «18.5» «18:5» は 18:05 とも 18:30 とも 18:50 とも読めるので読まない
	let m = /^(\d{1,2})[:時.](\d{2})(?:分)?(?::?\d{2}(?:\.\d+)?秒?)?$/.exec(text);
	if (m) return ok(shift(Number(m[1])), Number(m[2]));
	m = /^(\d{1,2})時(?:(半)|(\d{1,2})分?)?$/.exec(text);
	if (m) return ok(shift(Number(m[1])), m[2] ? 30 : Number(m[3] ?? 0));
	m = /^(\d{1,2})(\d{2})$/.exec(text);
	if (m && text.length >= 3) return ok(shift(Number(m[1])), Number(m[2]));
	m = /^(\d{1,2})$/.exec(text);
	if (m) return ok(shift(Number(m[1])), 0);
	return invalid;
}

export type TimeSlot = { startMinute: number; endMinute: number };
export type TimeRangesResult = {
	slots: readonly TimeSlot[];
	lastOrderMinute: number | null;
	isClosed: boolean;
	issue: NoteCode | null;
};

const TIME_TOKEN =
	"(?:翌[日朝]?|深夜|午前|午後|am|pm)?\\s*(?:\\d{3,4}(?!\\d)|\\d{1,2}(?:[:時.]\\s*(?:\\d{1,2}分?|半)?)?)\\s*(?:am|pm)?";
const RANGE_PATTERN = new RegExp(
	`(${TIME_TOKEN})\\s*(?:-|~|〜|から|to|–|—|―|−|‐|ー|→)+\\s*(${TIME_TOKEN}|ラスト|last)`,
	"gi",
);
const LAST_ORDER = "(?:l\\.?\\s*o\\.?|ラストオーダー|最終入店|最終受付)";
/** «L.O. 22:30»。後ろに «-23:00» が続くものは次の営業時間なので取らない */
const LAST_ORDER_BEFORE_TIME = new RegExp(`${LAST_ORDER}\\s*:?\\s*(${TIME_TOKEN})(?!\\s*(?:-|~|〜|\\d|:))`, "gi");
/** «22:30 L.O.» */
const LAST_ORDER_AFTER_TIME = new RegExp(`(${TIME_TOKEN})\\s*${LAST_ORDER}`, "gi");
const CLOSED_WORDS = /^(?:定休日?|休み?|お休み|休業日?|店休日?|休日|closed?|close|×|x|-|―|ー|✕|✖)$/i;

/** «11:30〜14:00 / 17:00〜翌1:00（L.O. 0:30）» */
export function parseTimeRanges(raw: string): TimeRangesResult {
	const none: TimeRangesResult = { slots: [], lastOrderMinute: null, isClosed: false, issue: null };
	let text = replaceKanjiNumbers(nfkc(raw)).trim();
	if (text === "") return none;
	if (CLOSED_WORDS.test(text.replace(/\s/g, ""))) return { ...none, isClosed: true };
	if (/^(?:24時間|終日)(?:営業)?$/.test(text.replace(/\s/g, "")))
		return { ...none, slots: [{ startMinute: 0, endMinute: 1440 }] };

	// «月〜金 11:00〜14:00 / 土日 …»。曜日ごとの時間が 1 つの欄にある。混ぜると全部の日が同じ時間になる
	if (/[月火水木金土日祝]/.test(text.replace(/翌日|終日|\d日/g, ""))) return { ...none, issue: "hours_invalid" };

	let lastOrderMinute: number | null = null;
	const takeLastOrder = (pattern: RegExp) => {
		text = text.replace(pattern, (_, time: string) => {
			const found = parseTime(time).minute;
			if (found !== null) lastOrderMinute = Math.max(lastOrderMinute ?? 0, found);
			return " ";
		});
	};
	takeLastOrder(LAST_ORDER_BEFORE_TIME);
	takeLastOrder(LAST_ORDER_AFTER_TIME);

	const slots: TimeSlot[] = [];
	for (const matched of text.matchAll(RANGE_PATTERN)) {
		const start = parseTime(matched[1]).minute;
		const end = parseTime(matched[2]).minute;
		if (start === null || end === null) return { ...none, lastOrderMinute, issue: "hours_invalid" };
		// «18:00-2:00» と «17:00-24:00»。終わりが始まり以前なら翌日
		const endMinute = end <= start ? end + 1440 : end;
		if (endMinute > 2160) return { ...none, lastOrderMinute, issue: "hours_invalid" };
		slots.push({ startMinute: start, endMinute });
	}
	if (slots.length === 0) return { ...none, lastOrderMinute, issue: "hours_invalid" };
	return { slots, lastOrderMinute, isClosed: false, issue: null };
}

export type DurationResult = { minutes: number | null; issue: NoteCode | null };

/** 滞在の長さ。DB の決まり（15〜720 分）に収まらないものは読まない */
export function parseDuration(raw: string): DurationResult {
	const text = replaceKanjiNumbers(nfkc(raw))
		.replace(/\s|制|程度|約|まで/g, "")
		.toLowerCase();
	if (isBlankWord(text)) return { minutes: null, issue: null };
	let minutes: number | null = null;
	let m = /^(\d+(?:\.\d+)?)(?:時間|h|hours?)(?:(半)|(\d{1,2})(?:分|m|min)?)?$/.exec(text);
	if (m) minutes = Math.round(Number(m[1]) * 60) + (m[2] ? 30 : Number(m[3] ?? 0));
	else if ((m = /^(\d+)(?:\.0+)?(?:分|m|min|minutes?)?$/.exec(text))) minutes = Number(m[1]);
	else if ((m = /^(\d{1,2}):(\d{2})(?::\d{2})?$/.exec(text))) minutes = Number(m[1]) * 60 + Number(m[2]);
	else if ((m = /^(\d\.\d+)$/.exec(text))) minutes = Math.round(Number(m[1]) * 60);
	// «2» とだけある列は時間の数
	if (m && minutes !== null && minutes <= 12 && /^\d+$/.test(text)) minutes *= 60;
	if (minutes === null || minutes < 15 || minutes > 720) return { minutes: null, issue: "duration_invalid" };
	return { minutes, issue: null };
}

const DAY_LETTERS = "日月火水木金土";
const DAY_WORDS_EN = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

export type DaysResult = {
	/** 0 = 日曜 … 6 = 土曜 */
	days: readonly number[];
	includesHoliday: boolean;
	issue: NoteCode | null;
};

/** «月〜金» «平日» «土・日・祝» «Mon-Fri» */
export function parseDays(raw: string): DaysResult {
	let text = nfkc(raw)
		.toLowerCase()
		.replace(/\s/g, "")
		.replace(/曜日?/g, "")
		.replace(/(sun|mon|tue|wed|thu|fri|sat)[a-z]*/g, (_, word: string) => DAY_LETTERS[DAY_WORDS_EN.indexOf(word)]);
	if (text === "") return { days: [], includesHoliday: false, issue: null };
	const days = new Set<number>();
	const addRange = (from: number, to: number) => {
		for (let day = from; ; day = (day + 1) % 7) {
			days.add(day);
			if (day === to) break;
		}
	};
	const take = (pattern: RegExp, apply: (match: RegExpMatchArray) => void) => {
		for (const match of text.matchAll(pattern)) apply(match);
		text = text.replace(pattern, "");
	};
	let includesHoliday = false;
	// 長い言葉から順に抜く。«祝日» «平日» «毎日» の «日» を日曜と読まないため
	take(/毎日|全日|年中無休|無休|everyday|daily/g, () => {
		addRange(0, 6);
		includesHoliday = true;
	});
	take(/平日|weekdays?/g, () => addRange(1, 5));
	take(/週末|weekends?/g, () => addRange(6, 0));
	take(/祝祭日|祝日|祭日|祝|holidays?/g, () => {
		includesHoliday = true;
	});
	take(/([日月火水木金土])(?:-|~|〜|から|ー|–|―|−)([日月火水木金土])/g, ([, from, to]) =>
		addRange(DAY_LETTERS.indexOf(from), DAY_LETTERS.indexOf(to)),
	);
	take(/[日月火水木金土]/g, ([letter]) => days.add(DAY_LETTERS.indexOf(letter)));
	text = text.replace(/[・,、/&+()と.]/g, "");
	const isRead = text === "" && (days.size > 0 || includesHoliday);
	return { days: [...days].sort((a, b) => a - b), includesHoliday, issue: isRead ? null : "day_unknown" };
}
