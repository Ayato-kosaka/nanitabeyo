/**
 * #2194 «いつ» を聞き取る（日付）。
 *
 * 【設計】
 * - 決められないときは決めない。2 通りに取れる言い方（«次の土曜»・日付と曜日の食い違い・
 *   日付が変わった後の «今日»）は、候補を近い順に全部返して聞き返させる。
 * - 今日が何日かは **店の時計** で決める。掛けてきた人や、動かしている機械の時差は見ない。
 * - 深夜営業の店では、日付が変わっても前日の営業が続いている。暦の今日と営業日の今日を両方持つ。
 * - «来週»«2 月» は日付ではなく **幅**（DateScope）として持つ。«来週なんですけど、金曜の 7 時で» のように
 *   間が空いても、前の発言で言われていても、曜日や «9 日» はその幅の中で探す。幅を捨てて «いちばん近い
 *   金曜» を取ると、1 週間・1 か月ずれた予約が、もっともらしい復唱つきで出来上がる。
 */
import { japaneseHolidays } from "../holidays";
import { addDays, dayOfWeek, toServiceTime } from "../serviceDate";
import { ENDS_BARE, isRefused, settle, toHiragana, type Mention, type Span, type SpeechText } from "./text";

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
	/** «来週»«2 月の土曜» だけで、日が決まらない。幅は scopes にある */
	| "too_wide"
	/** «9 日以降»«20 日ごろ» */
	| "around"
	/** «30 日» と言われたが、今月には無い */
	| "not_this_month"
	/** 2 月 30 日 */
	| "no_such_date"
	| "past";

/** «来週»«2 月» が指す日付の幅。両端を含む */
export type DateScope = { from: string; to: string };

/** scopes は、why が too_wide のときの «ここまでは分かった» 幅。次の発言の «9 日» を読むのに使う */
export type HeardDate = Heard<string, DateWhy> & { scopes?: readonly DateScope[] };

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
type Resolved = { dates: string[]; why: DateWhy | null; isInferred: boolean; scopes?: readonly DateScope[] };

const one = (date: string, isInferred: boolean): Resolved => ({ dates: [date], why: null, isInferred });
const many = (dates: readonly string[], why: DateWhy): Resolved => ({ dates: unique(dates), why, isInferred: true });
const none = (why: DateWhy): Resolved => ({ dates: [], why, isInferred: true });
const wide = (scopes: readonly DateScope[]): Resolved => ({ dates: [], why: "too_wide", isInferred: true, scopes });

/** 週の幅。週の始まりを日曜と考える人と月曜と考える人がいるので、前後の日曜を両方入れる */
const weekScope = (date: string): DateScope => {
	const monday = mondayOf(date);
	return { from: addDays(monday, -1), to: addDays(monday, 6) };
};
const monthScope = (year: number, month: number): DateScope => ({
	from: iso(year, month, 1),
	to: iso(year, month, daysInMonth(year, month)),
});
const monthScopeOf = (date: string): DateScope => monthScope(Number(date.slice(0, 4)), Number(date.slice(5, 7)));

/** その日がどれかの幅に入るか */
export const isInScopes = (date: string, scopes: readonly DateScope[]): boolean =>
	scopes.some(({ from, to }) => date >= from && date <= to);

/** 幅の中で条件に合う日を全部探し、1 つに決まるときだけ決める */
function resolveInScopes(
	scopes: readonly DateScope[],
	isWanted: (date: string) => boolean,
	clock: VoiceClock,
): Resolved | null {
	const found = scopes.map(({ from, to }) => {
		const dates: string[] = [];
		for (let date = from; date <= to; date = addDays(date, 1)) if (isWanted(date)) dates.push(date);
		return dates;
	});
	const all = unique(found.flat());
	if (all.length === 0) return null;
	const open = all.filter((date) => date >= clock.serviceDate);
	if (open.length === 0) return none("past");
	if (open.length === 1) return one(open[0], true);
	// «来月の土曜» は 4 日か 5 日ある。読み上げて選ばせるより、何日かを聞くほうが早い
	return found.some((dates) => dates.length > 2) ? wide(scopes) : many(open.sort(), "which_week");
}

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
 * 幅の手がかりが無い «9 日»。今月のその日。過ぎていれば来月。
 * near は会話でもう出ている日（«2 月 9 日» の後の «いや、10 日» は 2 月 10 日のこと）
 */
function resolveDay(day: number, clock: VoiceClock, near: string | null): Resolved {
	if (day < 1 || day > 31) return none("no_such_date");
	if (near !== null) {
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
	const thisMonth = inMonth(0);
	if (thisMonth && thisMonth >= base) return one(thisMonth, true);
	const next = inMonth(1) ?? inMonth(2)!;
	// 今月に無い日は «月末のつもり» かもしれないので、勝手に来月にしない
	return thisMonth ? one(next, true) : many([next], "not_this_month");
}

const WEEKDAYS = "日月火水木金土";
const WEEKDAY_KANA = ["にちよう", "げつよう", "かよう", "すいよう", "もくよう", "きんよう", "どよう"];
const WEEK_OFFSETS: Readonly<Record<string, number>> = {
	今週: 0,
	来週: 1,
	翌週: 1,
	次の週: 1,
	つぎの週: 1,
	再来週: 2,
};

/** 幅の手がかりが無い曜日。isNext は «次の土曜» */
function resolveWeekday(weekday: number, isNext: boolean, clock: VoiceClock, near: string | null): Resolved {
	const today = clock.calendarDate;
	if (!isNext && near !== null) {
		// 11 日（月）の後の «やっぱり金曜» は、同じ週の 15 日とも、近いほうの 8 日とも取れる
		const shift = (weekday - dayOfWeek(near) + 7) % 7;
		const inSameWeek = addDays(mondayOf(near), (weekday + 6) % 7);
		const dates = unique([inSameWeek, addDays(near, shift > 3 ? shift - 7 : shift)]).filter((date) => date > today);
		if (dates.length > 0) return dates.length === 1 ? one(dates[0], true) : many(dates.sort(), "which_week");
	}
	const nearest = addDays(today, (weekday - dayOfWeek(today) + 7) % 7);
	if (nearest === today) return many([today, addDays(today, 7)], "which_week");
	// «次の土曜» は、この週末と取る人と来週と取る人がいる。今週のその曜日がもう過ぎていれば 1 通り
	const isThisWeek = mondayOf(nearest) === mondayOf(today);
	return isNext && isThisWeek ? many([nearest, addDays(nearest, 7)], "which_week") : one(nearest, true);
}

function resolveRelative(days: number, clock: VoiceClock): Resolved {
	const { calendarDate, serviceDate } = clock;
	if (days < 0) return none("past");
	if (calendarDate === serviceDate) return one(addDays(calendarDate, days), true);
	// 日付が変わった後の «今日»«あした» は、寝る前の «今日» のことが多い。どちらかは決められない
	return many([addDays(calendarDate, days), addDays(serviceDate, days)], "after_midnight");
}

type Part = Mention<Resolved> & { family: "date" | "weekday" };
/** «来週»«2 月»。isPast は «先週»（その後ろの曜日は、来る日ではなく電話した日） */
type Wide = Span & { scopes: readonly DateScope[]; isPast: boolean; isRefused: boolean };
/** 曜日や «9 日»。どの週・どの月かは、前後の «来週»«2 月» を見てから決める */
type Loose = Span & {
	family: Part["family"];
	isWanted: (date: string) => boolean;
	resolve: (near: string | null) => Resolved;
	/** «週末» は土曜を見つけてから 2 日に広げる */
	isWeekend?: boolean;
};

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

const MONTH_WORDS: Readonly<Record<string, number>> = { 今月: 0, 来月: 1, 翌月: 1, 再来月: 2 };
/** «昨日予約した佐藤です» の «昨日» は、来る日ではない */
const WHEN_BOOKED =
	/^(?:の[^、。]{0,6})?(?:に|、)?(?:お?電話|ご?予約|ご?連絡|お願い|頼)[^、。]{0,4}?(?:した|しま|して|いただ|もら|入れ|んだ)/;
/** «来週か再来週の»«1 月、2 月の» のように並べたときのつなぎ */
const LISTED = /^(?:の)?(?:か|、|と|も|それとも|または|もしくは)+$/;
const CORRECTED = /いや|いえ|やっぱり?|やはり|違|ちが|間違え|まちがえ|訂正/;

type DateContext = { isAsked: boolean; near: string | null; scopes: readonly DateScope[] };
const NO_CONTEXT: DateContext = { isAsked: false, near: null, scopes: [] };

function collectParts(plain: string, clock: VoiceClock, ctx: DateContext): { parts: Part[]; wides: Wide[] } {
	const fixed: Part[] = [];
	const loose: Loose[] = [];
	const wides: Wide[] = [];
	const today = clock.calendarDate;
	const thisYear = Number(clock.serviceDate.slice(0, 4));
	let rest = plain;
	/** 読めた所を塗りつぶして、後の規則に見せない。false を返した規則は «読めなかった» */
	const take = (pattern: RegExp, read: (m: RegExpMatchArray, span: Span) => boolean | void) => {
		for (const m of rest.matchAll(new RegExp(pattern.source, "g"))) {
			const span = { start: m.index!, end: m.index! + m[0].length };
			if (read(m, span) === false) continue;
			rest = rest.slice(0, span.start) + "\u0000".repeat(m[0].length) + rest.slice(span.end);
		}
	};
	const takeDate = (pattern: RegExp, resolve: (m: RegExpMatchArray) => Resolved) =>
		take(pattern, (m, span) => {
			fixed.push({ ...span, family: "date", value: resolve(m) });
		});
	const takeWide = (pattern: RegExp, scopeOf: (m: RegExpMatchArray) => DateScope | null) =>
		take(pattern, (m, span) => {
			const scope = scopeOf(m);
			wides.push({
				...span,
				scopes: scope ? [scope] : [],
				isPast: scope === null,
				isRefused: isRefused(plain.slice(span.end, span.end + 24)),
			});
		});
	const yearOf = (word: string | undefined, digits: string | undefined) =>
		digits ? Number(digits) : word === "来年" ? thisYear + 1 : word === "今年" ? thisYear : null;

	// ---- 1 つに決まる日付
	takeDate(/(?:(\d{4})年の?|(来年|今年)の?)?(\d{1,2})月の?(\d{1,2})日/, (m) =>
		resolveMonthDay(yearOf(m[2], m[1]), Number(m[3]), Number(m[4]), clock),
	);
	takeDate(/(\d{4})[-/](\d{1,2})[-/](\d{1,2})/, (m) =>
		resolveMonthDay(Number(m[1]), Number(m[2]), Number(m[3]), clock),
	);
	takeDate(/(\d{1,2})\/(\d{1,2})(?!\d)/, (m) => resolveMonthDay(null, Number(m[1]), Number(m[2]), clock));
	takeDate(/(\d{1,2})月(\d{1,2})(?=$|[、。のにで])/, (m) => resolveMonthDay(null, Number(m[1]), Number(m[2]), clock));
	takeDate(/(\d{1,3})日後/, (m) => resolveRelative(Number(m[1]), clock));
	takeDate(/(\d{1,2})週間?後の?([日月火水木金土])曜日?/, (m) => {
		const monday = addDays(mondayOf(today), Number(m[1]) * 7);
		return one(addDays(monday, (WEEKDAYS.indexOf(m[2]) + 6) % 7), true);
	});
	takeDate(/(\d{1,2})週間?後|(再来週|来週)の(?:今日|きょう)/, (m) =>
		one(addDays(today, (m[1] ? Number(m[1]) : WEEK_OFFSETS[m[2]]) * 7), true),
	);

	// ---- 第 2 土曜。«第 1 月曜» を «1 月» と読まないよう、月より先に取る
	take(/(?:第(\d)(週)?の?|(最初|初め|はじめ|1番目|1回目)の|(最後|最終)の?)、?([日月火水木金土])曜日?/, (m, span) => {
		const weekday = WEEKDAYS.indexOf(m[5]);
		const isNth = (date: string) => {
			if (dayOfWeek(date) !== weekday) return false;
			const [y, month, day] = date.split("-").map(Number);
			if (m[4]) return day + 7 > daysInMonth(y, month);
			const nth = m[1] ? Number(m[1]) : 1;
			// «第 2 週の金曜» は、2 回目の金曜とも、暦の 2 行目の金曜とも取れる
			const row = Math.ceil((day + ((dayOfWeek(iso(y, month, 1)) + 6) % 7)) / 7);
			return Math.ceil(day / 7) === nth || (m[2] !== undefined && row === nth);
		};
		loose.push({
			...span,
			family: "date",
			isWanted: isNth,
			resolve: () => {
				const ahead = { from: clock.serviceDate, to: addDays(clock.serviceDate, 70) };
				for (let date = ahead.from; date <= ahead.to; date = addDays(date, 1)) {
					if (isNth(date)) return resolveInScopes([monthScopeOf(date)], isNth, clock)!;
				}
				return none("no_such_date");
			},
		});
	});

	// ---- 幅
	takeWide(/先々週|先週|先月|先々月|去年|昨年/, () => null);
	takeWide(/(再来週|来週|今週|翌週|次の週|つぎの週)中?/, (m) => {
		// «その次の週» は、いま話している日の次の週。«来週» は、いつでも今日から数える
		const from = /^(?:翌|次|つぎ)/.test(m[1]) ? (ctx.near ?? today) : today;
		return weekScope(addDays(from, WEEK_OFFSETS[m[1]] * 7));
	});
	takeWide(/(?:(今月|来月|再来月)の)?月末/, (m) => {
		const { to } = monthScopeOf(addMonths(today, MONTH_WORDS[m[1] ?? "今月"]));
		return { from: addDays(to, -6), to };
	});
	takeWide(/(\d{1,2})か月後/, (m) => monthScopeOf(addMonths(today, Number(m[1]))));
	takeWide(/(再来月|来月|翌月|今月)[中末]?/, (m) =>
		monthScopeOf(addMonths(m[1] === "翌月" ? (ctx.near ?? today) : today, MONTH_WORDS[m[1]])),
	);
	take(/(?:(\d{4})年の?|(来年|今年)の?)?(\d{1,2})月(?![曜\d])[中末]?/, (m, span) => {
		const month = Number(m[3]);
		if (month < 1 || month > 12) {
			fixed.push({ ...span, family: "date", value: none("no_such_date") });
			return;
		}
		const year = yearOf(m[2], m[1]) ?? (month >= Number(clock.serviceDate.slice(5, 7)) ? thisYear : thisYear + 1);
		const scopes = [monthScope(year, month)];
		wides.push({ ...span, scopes, isPast: false, isRefused: isRefused(plain.slice(span.end, span.end + 24)) });
	});
	takeWide(/来年/, () => ({ from: iso(thisYear + 1, 1, 1), to: iso(thisYear + 1, 12, 31) }));

	// ---- 言葉の日付
	// «やのあさって» は、3 日後の土地と 4 日後の土地がある
	takeDate(/や[のな]あさって/, () => many([addDays(today, 3), addDays(today, 4)], "which_week"));
	for (const [pattern, days] of RELATIVE_DAYS) takeDate(pattern, () => resolveRelative(days, clock));
	if (ctx.near !== null) {
		const { near } = ctx;
		takeDate(/(?:その)?(?:翌日|次の日|つぎの日)/, () => one(addDays(near, 1), true));
		takeDate(/(?:その)?前の日/, () => one(addDays(near, -1), true));
	}
	takeDate(TONIGHT, () => one(clock.serviceDate, true));
	for (const [pattern, month, day] of HOLIDAY_WORDS) {
		takeDate(pattern, () => {
			const found = resolveMonthDay(null, month, day, clock);
			return found.dates.length === 1 ? one(found.dates[0], true) : found;
		});
	}
	const year = Number(today.slice(0, 4));
	for (const [date, name] of [...japaneseHolidays(year), ...japaneseHolidays(year + 1)]) {
		if (date < clock.serviceDate || !/の日$|誕生日$|記念日$/.test(name) || name === "国民の休日") continue;
		takeDate(new RegExp(toHiragana(name).replace("こども", "(?:こども|子ども|子供)")), () => one(date, true));
	}

	// ---- 曜日と «9 日»
	// «来週末» の «来週» はもう読んであるので、残った «末» が週末を指す
	take(/(?:(次|つぎ)の?)?(?:週末|土日)|\u0000末/, (m, span) => {
		loose.push({
			start: m[0].endsWith("\u0000末") ? span.end - 1 : span.start,
			end: span.end,
			family: "weekday",
			isWanted: (date) => dayOfWeek(date) === 6,
			resolve: () => resolveWeekday(6, m[1] !== undefined, clock, null),
			isWeekend: true,
		});
	});
	take(
		/(?:(今度|こんど|次|つぎ)の?、?)?(?:([日月火水木金土])曜日?|\(([日月火水木金土])\)|(どよう|にちよう|げつよう|かよう|すいよう|もくよう|きんよう)び?)/,
		(m, span) => {
			const weekday = m[4] ? WEEKDAY_KANA.indexOf(m[4]) : WEEKDAYS.indexOf(m[2] ?? m[3]);
			const isNext = m[1] === "次" || m[1] === "つぎ";
			loose.push({
				...span,
				family: "weekday",
				isWanted: (date) => dayOfWeek(date) === weekday,
				resolve: (near) => resolveWeekday(weekday, isNext, clock, near),
			});
		},
	);
	const takeDay = (day: number, span: Span) => {
		loose.push({
			...span,
			family: "date",
			isWanted: (date) => Number(date.slice(8)) === day,
			resolve: (near) => resolveDay(day, clock, near),
		});
	};
	take(/(?:(\d{1,2})(?:、|,|~|-|から|か))?(\d{1,2})日(?!間|後|以内|前(?!後)|連|ぶり|中|のうち)/, (m, span) => {
		const before = plain.slice(0, span.start);
		// «あと 3 日»«1 月 9 日の残り 2 日» は日数
		if (/(?:あと|後|残り|のこり)$/.test(before)) return false;
		// «9、10 日» は 9 日か 10 日。«19:30、9 日» の 30 は時刻
		if (m[1] && !/[:/\d]$/.test(before)) {
			takeDay(Number(m[1]), { start: span.start, end: span.start + m[1].length });
			takeDay(Number(m[2]), { start: span.end - m[2].length - 1, end: span.end });
			return;
		}
		takeDay(Number(m[2]), { start: span.end - m[2].length - 1, end: span.end });
	});
	if (ctx.isAsked) {
		take(new RegExp(`^、?(\\d{1,2})(?=${ENDS_BARE})`), (m, span) => takeDay(Number(m[1]), span));
	}

	// ---- 幅の中で決める
	wides.sort((a, b) => a.start - b.start);
	loose.sort((a, b) => a.start - b.start);
	fixed.sort((a, b) => a.start - b.start);
	const used = new Set<Wide>();
	const parts: Part[] = [];
	/** その言葉にかかる «来週»。直前のもの。«来週か再来週の» は両方 */
	const widesFor = (at: number): readonly Wide[] => {
		const before = wides.filter((w) => w.end <= at && !w.isRefused);
		let first = before.length - 1;
		while (first > 0 && LISTED.test(plain.slice(before[first - 1].end, before[first].start))) first--;
		return before.slice(Math.max(first, 0));
	};
	const lastDate = (at: number) =>
		[...parts, ...fixed].reduce<Part | null>(
			(found, part) =>
				part.end <= at && part.value.dates.length === 1 && (!found || part.end > found.end) ? part : found,
			null,
		)?.value.dates[0] ?? ctx.near;

	for (const item of loose) {
		const over = widesFor(item.start);
		if (over.some((w) => w.isPast)) continue;
		const alone = item.resolve(lastDate(item.start));
		if (over.length > 0) {
			const inside = resolveInScopes(
				over.flatMap((w) => w.scopes),
				item.isWanted,
				clock,
			);
			const isFirst = !over.some((w) => used.has(w));
			const isCorrected = CORRECTED.test(plain.slice(over[over.length - 1].end, item.start));
			over.forEach((w) => used.add(w));
			// «来週の金曜か 9 日» の 9 日は、来週とは別の話。«来週、いや 9 日» も同じ
			const value =
				inside === null
					? isFirst && !isCorrected
						? doubt(alone)
						: alone
					: isFirst && isCorrected && item.family === "weekday"
						? either(inside, alone)
						: inside;
			parts.push({ start: item.start, end: item.end, family: item.family, value });
			continue;
		}
		const refused = wides.filter((w) => w.isRefused).flatMap((w) => w.scopes);
		if (refused.length > 0 && alone.dates.some((date) => isInScopes(date, refused))) {
			// «今週は無理なので土曜で» の土曜は、今週の土曜ではない
			const others = alone.dates.filter((date) => !isInScopes(date, refused));
			const next = alone.dates.map((date) => addDays(date, 7)).filter((date) => !isInScopes(date, refused));
			const value = item.family === "weekday" && next.length > 0 ? many(next, "which_week") : doubt(alone);
			parts.push({ ...item, value: others.length > 0 ? many(others, "which_week") : value });
			continue;
		}
		const after = wides.find((w) => !w.isRefused && !w.isPast);
		if (after) {
			// «金曜日、来週の»。後から足した言葉なので、食い違えば両方を挙げて確かめる
			used.add(after);
			const inside = resolveInScopes(after.scopes, item.isWanted, clock);
			parts.push({ ...item, value: inside === null ? doubt(alone) : either(inside, alone) });
			continue;
		}
		const earlier = ctx.scopes.length > 0 ? resolveInScopes(ctx.scopes, item.isWanted, clock) : null;
		parts.push({ ...item, value: earlier ?? (ctx.scopes.length > 0 ? doubt(alone) : alone) });
	}
	for (const part of fixed) {
		if (part.value.why === "past" && WHEN_BOOKED.test(plain.slice(part.end))) continue;
		const over = widesFor(part.start);
		const scopes = over.flatMap((w) => w.scopes);
		const isOutside =
			over.length > 0 && !over.some((w) => used.has(w)) && !part.value.dates.some((date) => isInScopes(date, scopes));
		const isCorrected = over.length > 0 && CORRECTED.test(plain.slice(over[over.length - 1].end, part.start));
		// «あしたか来週» は、あしたに決めていない
		const isListed = wides.some(
			(w) =>
				w.start >= part.end &&
				!w.isRefused &&
				/^(?:の)?(?:か|または|もしくは|それとも)/.test(plain.slice(part.end, w.start)),
		);
		over.forEach((w) => used.add(w));
		parts.push((isOutside && !isCorrected) || isListed ? { ...part, value: doubt(part.value) } : part);
	}
	const weekends = loose.filter((item) => item.isWeekend).map((item) => item.start);
	return {
		parts: parts
			.map((part) => (weekends.includes(part.start) ? { ...part, value: weekendOf(part.value, clock) } : part))
			.sort((a, b) => a.start - b.start),
		wides,
	};
}

/** «週末» は土曜か日曜のどちらか。過ぎた土曜は挙げない */
const weekendOf = (r: Resolved, clock: VoiceClock): Resolved =>
	r.dates.length === 0
		? r
		: many(
				r.dates.flatMap((date) => [date, addDays(date, 1)]).filter((date) => date >= clock.serviceDate),
				r.why ?? "several",
			);

/** 言われた週・月と合わない日。その日でよいかを確かめる */
const doubt = (r: Resolved): Resolved => (r.dates.length === 0 ? r : many(r.dates, "mismatch"));
/** 2 通りに取れて、答えが違うときだけ確かめる */
function either(a: Resolved, b: Resolved): Resolved {
	if (a.dates.length === 0) return a.why === "past" ? b : a;
	if (b.dates.length === 0 || a.dates.join() === b.dates.join()) return a;
	return many([...a.dates, ...b.dates].sort(), "which_week");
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
	// «来月の土曜日、13 日»。曜日だけでは決まらなくても、日付があれば決まる
	if (weekday.value.why === "too_wide") return date.value;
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

/** «9 日以降»«20 日ごろ» は、その日と決めない */
const LOOSELY = /^の?(?:以降|以後|過ぎ|すぎ|前後|頃|ころ|ごろ|あたり|辺り|くらい|ぐらい|より|まで)/;
const readParts = (plain: string, clock: VoiceClock, ctx: DateContext) => {
	const { parts, wides } = collectParts(plain, clock, ctx);
	const merged = mergeParts(plain, parts).map((part) =>
		part.value.dates.length > 0 && LOOSELY.test(plain.slice(part.end))
			? { ...part, value: many(part.value.dates, part.value.why ?? "around") }
			: part,
	);
	return { parts: merged, wides: wides.filter((w) => !w.isPast) };
};

/** 文の中の日付を全部。言い換えを確かめるとき（gate.ts）は、全部が合っていないといけない */
export function dateMentions(text: SpeechText, clock: VoiceClock): readonly { dates: readonly string[] }[] {
	return readParts(text.plain, clock, NO_CONTEXT).parts.map((part) => part.value);
}

export type HearDateOptions = {
	/** いま日付を聞いている（«9» だけでも 9 日と読む） */
	isAsked?: boolean;
	/** 会話でもう出ている日 */
	near?: string | null;
	/** 前の発言で言われた «来週»«2 月» */
	scopes?: readonly DateScope[];
};

export function hearDate(text: SpeechText, clock: VoiceClock, options: HearDateOptions = {}): HeardDate {
	const { isAsked = false, near = null, scopes: said = [] } = options;
	const { parts, wides } = readParts(text.plain, clock, { isAsked, near, scopes: said });
	const settled = settle(text.plain, parts, isSameResolved);
	if (settled.values.length === 0) {
		// 日が 1 つも残らなければ、«来週» だけでも覚えて返す（«来週は火曜以外で»）
		const open = settle(
			text.plain,
			wides.map((w) => ({ ...w, value: w.scopes })),
			(a, b) => a[0].from === b[0].from,
		);
		const spans = [...settled.spans, ...open.spans];
		if (open.values.length === 0) return { kind: "none" };
		return { kind: "ambiguous", options: [], why: "too_wide", spans, scopes: open.values.flat() };
	}
	const { spans, wasCorrected } = settled;
	const exact = settled.values.filter((v) => v.why !== "too_wide");
	const values = exact.length > 0 ? exact : settled.values;
	if (values.length === 1) {
		const [{ dates, why, isInferred, scopes }] = values;
		if (why === "too_wide") return { kind: "ambiguous", options: [], why, spans, scopes: scopes ?? [] };
		if (dates.length === 0) return { kind: "invalid", why: why ?? "no_such_date", spans };
		if (why === null) {
			// «今週の土曜» の «今週» も、この日付を言った言葉
			const around = wides.filter((w) => isInScopes(dates[0], w.scopes));
			return { kind: "value", value: dates[0], isInferred, wasCorrected, spans: [...spans, ...around] };
		}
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
