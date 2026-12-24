/**
 * #2194 «いつ» を聞き取る（日付）。
 *
 * 【設計】
 * - 決められないときは決めない。2 通りに取れる言い方（«次の土曜»・日付と曜日の食い違い・
 *   日付が変わった後の «今日»）は、候補を近い順に全部返して聞き返させる。
 * - 今日が何日かは **店の時計** で決める。掛けてきた人や、動かしている機械の時差は見ない。
 * - 深夜営業の店では、日付が変わっても前日の営業が続いている。暦の今日と営業日の今日を両方持つ。
 */
import { japaneseHolidays } from "../holidays";
import { addDays, dayOfWeek, toServiceTime } from "../serviceDate";
import { settle, toHiragana, type Mention, type Span, type SpeechText } from "./text";

export type Heard<T, Why extends string = string> =
	| { kind: "none" }
	/** isInferred: 言葉から計算した・補った値。必ず言い直して確かめる */
	| { kind: "value"; value: T; isInferred: boolean; wasCorrected: boolean; spans: readonly Span[] }
	| { kind: "ambiguous"; options: readonly T[]; why: Why; spans: readonly Span[] }
	| { kind: "invalid"; why: Why; spans: readonly Span[] };

export type DateWhy =
	/** «次の土曜» のように 2 通りに取れる */
	| "which_week"
	/** «1 月 10 日の土曜» のように食い違う */
	| "mismatch"
	/** 日付が変わった後、閉店までの «今日» */
	| "after_midnight"
	/** 2 つ以上の日を言った */
	| "several"
	/** «来週»«3 か月後» だけで、日が決まらない */
	| "too_wide"
	/** «30 日» と言われたが、今月には無い */
	| "not_this_month"
	/** 2 月 30 日 */
	| "no_such_date"
	| "past";

/** 店の時計での «いま» */
export type VoiceClock = {
	/** 暦の今日 */
	calendarDate: string;
	/** 営業日の今日。閉店までは前日のまま */
	serviceDate: string;
	/** 営業日の 0:00 からの分 */
	minute: number;
};

export function voiceClock(nowMs: number, store: { timeZone: string; dayEndHour: number }): VoiceClock {
	const now = new Date(nowMs);
	const service = toServiceTime(now, store.timeZone, store.dayEndHour);
	return {
		calendarDate: toServiceTime(now, store.timeZone, 24).serviceDate,
		serviceDate: service.serviceDate,
		minute: service.minute,
	};
}

const pad = (n: number) => String(n).padStart(2, "0");
const iso = (y: number, m: number, d: number) => `${y}-${pad(m)}-${pad(d)}`;
const daysInMonth = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();
const isRealDate = (y: number, m: number, d: number) => m >= 1 && m <= 12 && d >= 1 && d <= daysInMonth(y, m);
const daysBetween = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);
const unique = (dates: readonly string[]) => [...new Set(dates)];

function addMonths(date: string, months: number): string {
	const [y, m, d] = date.split("-").map(Number);
	const index = y * 12 + (m - 1) + months;
	const year = Math.floor(index / 12);
	const month = (index % 12) + 1;
	return iso(year, month, Math.min(d, daysInMonth(year, month)));
}

/** 月曜始まりの週の月曜 */
const mondayOf = (date: string) => addDays(date, -((dayOfWeek(date) + 6) % 7));

/** dates が空なら «日付としては読めるが、受けられない»。why がその理由 */
type Resolved = { dates: string[]; why: DateWhy | null; isInferred: boolean };

const one = (date: string, isInferred: boolean): Resolved => ({ dates: [date], why: null, isInferred });
const many = (dates: readonly string[], why: DateWhy): Resolved => ({ dates: unique(dates), why, isInferred: true });
const none = (why: DateWhy): Resolved => ({ dates: [], why, isInferred: true });

/**
 * «1 月 9 日»。年を言わないときは次に来るその日にする。ただし «この前の日» を来年と取らない
 * （1 月 6 日に «1 月 5 日» と言われたら、来年の話ではなく言い間違い）
 */
function resolveMonthDay(year: number | null, month: number, day: number, clock: VoiceClock): Resolved {
	const base = clock.serviceDate;
	const thisYear = Number(base.slice(0, 4));
	if (year !== null) {
		if (!isRealDate(year, month, day)) return none("no_such_date");
		const date = iso(year, month, day);
		return date < base ? none("past") : one(date, false);
	}
	if (!isRealDate(thisYear, month, day)) {
		return isRealDate(thisYear + 1, month, day) && daysBetween(base, iso(thisYear + 1, month, day)) < 330
			? one(iso(thisYear + 1, month, day), true)
			: none("no_such_date");
	}
	const date = iso(thisYear, month, day);
	if (date >= base) return one(date, false);
	const next = iso(thisYear + 1, month, day);
	return isRealDate(thisYear + 1, month, day) && daysBetween(base, next) < 330 ? one(next, true) : none("past");
}

/**
 * «9 日»。今月のその日。過ぎていれば来月。
 * near は会話でもう出ている日（«2 月 9 日» の後の «いや、10 日» は 2 月 10 日のこと）
 */
function resolveDay(day: number, monthOffset: number | null, clock: VoiceClock, near: string | null = null): Resolved {
	if (day < 1 || day > 31) return none("no_such_date");
	if (monthOffset === null && near !== null) {
		const [y, m] = near.split("-").map(Number);
		if (isRealDate(y, m, day) && iso(y, m, day) >= clock.serviceDate) return one(iso(y, m, day), true);
	}
	const base = clock.serviceDate;
	const inMonth = (offset: number) => {
		const [y, m] = addMonths(`${base.slice(0, 7)}-01`, offset)
			.split("-")
			.map(Number);
		return isRealDate(y, m, day) ? iso(y, m, day) : null;
	};
	if (monthOffset !== null) {
		const date = inMonth(monthOffset);
		if (!date) return none("no_such_date");
		return date < base ? none("past") : one(date, true);
	}
	const thisMonth = inMonth(0);
	if (thisMonth && thisMonth >= base) return one(thisMonth, true);
	const next = inMonth(1) ?? inMonth(2)!;
	// 今月に無い日は «月末のつもり» かもしれないので、勝手に来月にしない
	return thisMonth ? one(next, true) : many([next], "not_this_month");
}

const WEEKDAYS = "日月火水木金土";
const WEEK_OFFSETS: Readonly<Record<string, number>> = { 今週: 0, 来週: 1, 翌週: 1, 次の週: 1, 再来週: 2 };

function resolveWeekday(weekday: number, week: string | null, clock: VoiceClock, near: string | null = null): Resolved {
	const today = clock.calendarDate;
	if (week === null && near !== null) {
		const shift = (weekday - dayOfWeek(near) + 7) % 7;
		const date = addDays(near, shift > 3 ? shift - 7 : shift);
		if (date > today) return one(date, true);
	}
	const nearest = addDays(today, (weekday - dayOfWeek(today) + 7) % 7);
	if (week !== null && week in WEEK_OFFSETS) {
		const offset = WEEK_OFFSETS[week];
		const inWeek = addDays(mondayOf(today), offset * 7 + ((weekday + 6) % 7));
		// 日曜だけは、週の始まりを日曜と考える人と 7 日ずれる
		const dates = (weekday === 0 ? [addDays(inWeek, -7), inWeek] : [inWeek]).filter((date) => date >= today);
		if (dates.length === 0) return none("past");
		return dates.length === 1 ? one(dates[0], true) : many(dates, "which_week");
	}
	if (nearest === today) return many([today, addDays(today, 7)], "which_week");
	// «次の土曜» は、この週末と取る人と来週と取る人がいる。今週のその曜日がもう過ぎていれば 1 通り
	const isThisWeek = mondayOf(nearest) === mondayOf(today);
	if (week === "次" && isThisWeek) return many([nearest, addDays(nearest, 7)], "which_week");
	return one(nearest, true);
}

function resolveRelative(days: number, clock: VoiceClock): Resolved {
	const { calendarDate, serviceDate } = clock;
	if (days < 0) return none("past");
	if (calendarDate === serviceDate) return one(addDays(calendarDate, days), true);
	// 日付が変わった後の «今日»«あした» は、寝る前の «今日» のことが多い。どちらかは決められない
	return many([addDays(calendarDate, days), addDays(serviceDate, days)], "after_midnight");
}

type Part = Mention<Resolved> & { family: "date" | "weekday" | "week" | "month" };

const RELATIVE_DAYS: readonly (readonly [RegExp, number])[] = [
	[/明々後日|明明後日|しあさって/g, 3],
	[/明後日|あさって|みょうごにち/g, 2],
	[/一昨日|おととい|おとつい/g, -2],
	[/昨日|きのう|さくじつ|昨夜|昨晩|ゆうべ/g, -1],
	[/明日|あした|(?:^|[、。の])あす|みょうにち|明晩/g, 1],
	[/今日|本日|(?:^|[、。])きょう|ほんじつ/g, 0],
];
/** «いまから»«今夜» は、日付が変わっていても «いま続いている営業» のこと */
const TONIGHT = /今晩(?!は[。、!]?$)|今夜|こんや|これから|今から|いまから|この後|このあと/g;

const HOLIDAY_WORDS: readonly (readonly [RegExp, number, number])[] = [
	[/大晦日|大みそか|おおみそか/g, 12, 31],
	[/元日|元旦|がんたん/g, 1, 1],
	[/くりすますいぶ|いぶ(?=の|に|で)/g, 12, 24],
	[/くりすます(?!いぶ|ぷ|け|め|こ)/g, 12, 25],
	[/ばれんたいん(?:でー)?/g, 2, 14],
	[/ほわいとでー/g, 3, 14],
];

function collectParts(plain: string, clock: VoiceClock, isAsked: boolean, near: string | null): Part[] {
	const parts: Part[] = [];
	let rest = plain;
	const take = (pattern: RegExp, family: Part["family"], resolve: (m: RegExpMatchArray) => Resolved | null) => {
		for (const m of rest.matchAll(new RegExp(pattern.source, "g"))) {
			const value = resolve(m);
			if (!value) continue;
			const start = m.index!;
			const end = m.index! + m[0].length;
			parts.push({ value, start, end, family });
			rest = rest.slice(0, start) + "\u0000".repeat(end - start) + rest.slice(end);
		}
	};
	/** 同じ文でもう出た日があれば、それを手がかりにする */
	const nearest = (at: number) =>
		parts.reduce<Part | null>(
			(found, part) =>
				part.family === "date" && part.end <= at && part.value.dates.length === 1 && (!found || part.end > found.end)
					? part
					: found,
			null,
		)?.value.dates[0] ?? near;
	const yearOf = (m: RegExpMatchArray) => {
		if (m[1]) return Number(m[1]);
		const base = Number(clock.serviceDate.slice(0, 4));
		return m[2] === "来年" ? base + 1 : m[2] === "今年" ? base : null;
	};

	take(/(?:(\d{4})年の?|(来年|今年)の?)?(\d{1,2})月の?(\d{1,2})日/, "date", (m) =>
		resolveMonthDay(yearOf(m), Number(m[3]), Number(m[4]), clock),
	);
	take(/(\d{4})[-/](\d{1,2})[-/](\d{1,2})/, "date", (m) =>
		resolveMonthDay(Number(m[1]), Number(m[2]), Number(m[3]), clock),
	);
	take(/(\d{1,2})\/(\d{1,2})(?!\d)/, "date", (m) => resolveMonthDay(null, Number(m[1]), Number(m[2]), clock));
	take(/(\d{1,2})月(\d{1,2})(?=$|[、。のにで])/, "date", (m) =>
		resolveMonthDay(null, Number(m[1]), Number(m[2]), clock),
	);
	take(/(今月|来月|再来月)?の?第(\d)の?([日月火水木金土])曜日?/, "date", (m) => {
		const nth = (offset: number) => {
			const first = addMonths(`${clock.calendarDate.slice(0, 7)}-01`, offset);
			const date = addDays(first, ((WEEKDAYS.indexOf(m[3]) - dayOfWeek(first) + 7) % 7) + (Number(m[2]) - 1) * 7);
			return date.slice(0, 7) === first.slice(0, 7) ? date : null;
		};
		const offset = m[1] ? ["今月", "来月", "再来月"].indexOf(m[1]) : null;
		const date = offset === null ? [nth(0), nth(1)].find((d) => d !== null && d >= clock.serviceDate) : nth(offset);
		if (!date) return none("no_such_date");
		return date < clock.serviceDate ? none("past") : one(date, true);
	});
	take(/(今月|来月|再来月)の?(\d{1,2})日(?!間|後|以内|前)/, "date", (m) =>
		resolveDay(Number(m[2]), ["今月", "来月", "再来月"].indexOf(m[1]), clock),
	);
	take(/(\d{1,3})日後/, "date", (m) => resolveRelative(Number(m[1]), clock));
	take(/(\d{1,2})週間?後の?([日月火水木金土])曜日?/, "date", (m) => {
		const monday = addDays(mondayOf(clock.calendarDate), Number(m[1]) * 7);
		return one(addDays(monday, (WEEKDAYS.indexOf(m[2]) + 6) % 7), true);
	});
	take(/(\d{1,2})週間?後|(来週|再来週)の(?:今日|きょう)/, "date", (m) =>
		one(addDays(clock.calendarDate, (m[1] ? Number(m[1]) : WEEK_OFFSETS[m[2]]) * 7), true),
	);
	take(/(\d{1,2})か月後|(再来月|来月)/, "month", (m) =>
		many([addMonths(clock.calendarDate, m[1] ? Number(m[1]) : m[2] === "来月" ? 1 : 2)], "too_wide"),
	);
	take(/(?:(再来週|来週|今週|翌週|次の週|今度|こんど|次|つぎ)の?)?(?:週末|土日)/, "weekday", (m) => {
		const week = m[1] ?? null;
		const days = [6, 0].map((w) => resolveWeekday(w, week, clock)).flatMap((r) => r.dates.slice(0, 1));
		return days.length === 0 ? none("past") : many(days.sort(), "several");
	});
	take(
		/(?:(再来週|来週|今週|翌週|次の週|今度|こんど|次|つぎ)の?、?)?(?:([日月火水木金土])曜日?|\(([日月火水木金土])\)|(どよう|にちよう|げつよう|かよう|すいよう|もくよう|きんよう)び?)/,
		"weekday",
		(m) => {
			const kana = ["にちよう", "げつよう", "かよう", "すいよう", "もくよう", "きんよう", "どよう"];
			const weekday = m[2] || m[3] ? WEEKDAYS.indexOf(m[2] ?? m[3]) : kana.indexOf(m[4]);
			const week = m[1] === "つぎ" ? "次" : m[1] === "こんど" ? "今度" : (m[1] ?? null);
			return resolveWeekday(weekday, week, clock, nearest(m.index!));
		},
	);
	take(/(再来週|来週|今週|翌週)中?/, "week", (m) =>
		many([addDays(mondayOf(clock.calendarDate), WEEK_OFFSETS[m[1]] * 7)], "too_wide"),
	);
	for (const [pattern, days] of RELATIVE_DAYS) take(pattern, "date", () => resolveRelative(days, clock));
	take(TONIGHT, "date", () => one(clock.serviceDate, true));
	for (const [pattern, month, day] of HOLIDAY_WORDS) {
		take(pattern, "date", () => {
			const found = resolveMonthDay(null, month, day, clock);
			return found.dates.length === 1 ? one(found.dates[0], true) : found;
		});
	}
	const year = Number(clock.calendarDate.slice(0, 4));
	for (const [date, name] of [...japaneseHolidays(year), ...japaneseHolidays(year + 1)]) {
		if (date < clock.serviceDate || !/の日$|誕生日$|記念日$/.test(name) || name === "国民の休日") continue;
		take(new RegExp(toHiragana(name).replace("こども", "(?:こども|子ども|子供)")), "date", () => one(date, true));
	}
	take(/(\d{1,2})日(?!間|後|以内|前|連|ぶり|中)/, "date", (m) =>
		resolveDay(Number(m[1]), null, clock, nearest(m.index!)),
	);
	if (isAsked) {
		take(/^、?(\d{1,2})(?=$|[、。]|です|で(?:お願い)?|にお願い)/, "date", (m) =>
			resolveDay(Number(m[1]), null, clock, near),
		);
	}
	return parts.sort((a, b) => a.start - b.start);
}

/** «1 月 10 日の土曜»«あした、7 日» のように、同じ日を 2 通りに言ったものをまとめる */
function mergeParts(plain: string, parts: readonly Part[]): Part[] {
	const merged: Part[] = [];
	for (const part of parts) {
		const last = merged[merged.length - 1];
		const gap = last ? plain.slice(last.end, part.start) : "";
		const isSameDay =
			last !== undefined &&
			/^(?:の|、|,|\(|\)|です|ですね|ね|で|は|が)*$/.test(gap) &&
			(last.family !== part.family || /^の?$/.test(gap));
		if (!isSameDay) {
			merged.push({ ...part });
			continue;
		}
		merged[merged.length - 1] = { ...last, end: part.end, value: combine(last, part) };
	}
	return merged;
}

function combine(a: Part, b: Part): Resolved {
	const isWide = (part: Part) => part.family === "week" || part.family === "month";
	const wide = isWide(a) ? a : isWide(b) ? b : null;
	if (wide) {
		// «3 か月後の 4 月 10 日»«来週の 12 日»。広い言い方と合っていれば、日付のほうを取る
		const exact = wide === a ? b : a;
		if (exact.value.dates.length === 0) return exact.value;
		const [hint] = wide.value.dates;
		const isInside = exact.value.dates.some((date) =>
			wide.family === "week" ? mondayOf(date) === hint : date.slice(0, 7) === hint.slice(0, 7),
		);
		return isInside ? exact.value : many([...exact.value.dates, hint], "mismatch");
	}
	const weekday = a.family === "weekday" ? a : b.family === "weekday" ? b : null;
	if (!weekday) {
		const same = a.value.dates.filter((date) => b.value.dates.includes(date));
		if (same.length > 0) return { dates: same, why: same.length > 1 ? "which_week" : null, isInferred: false };
		if (a.value.dates.length === 0) return a.value.why === "past" ? a.value : b.value;
		if (b.value.dates.length === 0) return b.value;
		return many([...a.value.dates, ...b.value.dates], "mismatch");
	}
	const date = weekday === a ? b : a;
	if (date.value.dates.length === 0) return date.value;
	if (weekday.value.dates.length === 0) return weekday.value;
	const wanted = weekday.value.dates.map(dayOfWeek);
	const agreed = date.value.dates.filter((d) => wanted.includes(dayOfWeek(d)));
	// 曜日まで合えば、それ以上は確かめなくてよい
	if (agreed.length === 1) return one(agreed[0], false);
	if (agreed.length > 1) return many(agreed, "which_week");
	const near = weekday.value.dates.map((d) => {
		const [target] = date.value.dates;
		const shift = (dayOfWeek(d) - dayOfWeek(target) + 7) % 7;
		return addDays(target, shift > 3 ? shift - 7 : shift);
	});
	return many([...date.value.dates, ...near], "mismatch");
}

const isSameResolved = (a: Resolved, b: Resolved) => a.why === b.why && a.dates.join() === b.dates.join();

/** 文の中の日付を全部。言い換えを確かめるとき（gate.ts）は、全部が合っていないといけない */
export function dateMentions(text: SpeechText, clock: VoiceClock): readonly { dates: readonly string[] }[] {
	return mergeParts(text.plain, collectParts(text.plain, clock, false, null)).map((part) => part.value);
}

export type HearDateOptions = {
	/** いま日付を聞いている（«9» だけでも 9 日と読む） */
	isAsked?: boolean;
	/** 会話でもう出ている日 */
	near?: string | null;
};

export function hearDate(text: SpeechText, clock: VoiceClock, options: HearDateOptions = {}): Heard<string, DateWhy> {
	const parts = mergeParts(text.plain, collectParts(text.plain, clock, options.isAsked ?? false, options.near ?? null));
	if (parts.length === 0) return { kind: "none" };
	const settled = settle(text.plain, parts, isSameResolved);
	const { spans, wasCorrected } = settled;
	// 広い言い方だけのものは、日付が別に言われていれば要らない
	const exact = settled.values.filter((v) => v.why !== "too_wide");
	const values = exact.length > 0 ? exact : settled.values;
	if (values.length === 0) return { kind: "none" };
	if (values.length === 1) {
		const [{ dates, why, isInferred }] = values;
		if (dates.length === 0) return { kind: "invalid", why: why ?? "no_such_date", spans };
		if (why === null) return { kind: "value", value: dates[0], isInferred, wasCorrected, spans };
		return { kind: "ambiguous", options: dates, why, spans };
	}
	const dates = unique(values.flatMap((v) => v.dates));
	if (dates.length === 0) return { kind: "invalid", why: values[0].why ?? "past", spans };
	if (dates.length === 1) return { kind: "value", value: dates[0], isInferred: true, wasCorrected, spans };
	return { kind: "ambiguous", options: dates.slice(0, 3), why: "several", spans };
}

/** 暦にある日か（«2027-02-30» は無い） */
export function isCalendarDate(date: string): boolean {
	const at = new Date(`${date}T00:00:00Z`);
	return !Number.isNaN(at.getTime()) && at.toISOString().slice(0, 10) === date;
}

/** その日を含む週の月曜。«来週のほう» と言われたとき、候補のどれかを当てる */
export const weekOf = (date: string): string => mondayOf(date);
