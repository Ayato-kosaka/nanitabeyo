/**
 * #2282 電話のメモ（打った文・録音から変換した文）から、予約の内容を読み取る。
 *
 * 【設計】
 * - 端末の中だけで動く純粋な関数。通信が切断されていても読み取れ、氏名や電話番号が端末の外へ出ない。
 * - 日付・時刻・人数・コース・アレルギーの読み方は、電話の聞き取り（shared/domain/voice の hear）と同じ。
 *   ここで持つのは «メモの書き方» と «どこまで確かか» の判断だけ。
 * - 結果は入力欄の下書きにしかならない。登録するかどうかは担当者が決める。
 */
import { periodsFor, type ServicePeriod } from "../availability";
import { japaneseHolidayName } from "../holidays";
import { addDays, dayOfWeek } from "../serviceDate";
import { hear, type Hearing } from "../voice/hear";
import { voiceClock, type DateWhy } from "../voice/hearDate";
import { checkJapanesePhone, type PhoneWhy } from "../voice/hearContact";
import type { PartyWhy, PartyWords } from "../voice/hearParty";
import { minutesOf, resolveTime } from "../voice/hearTime";
import { ANY, NO_COURSE } from "../voice/hearWishes";
import { spokenCourses, spokenSeatTypes } from "../voice/spokenNames";
import type { TimeWords } from "../voice/types";
import { memoNames } from "./memoName";
import { COMPANY, HONORIFIC, splitMemo, toSpoken, type MemoLine, type MemoPiece } from "./memoText";
import type { BookingMemo, MemoContext, MemoParty, MemoRead, MemoWhy } from "./types";

const missing = <T>(why: MemoWhy | null = null): MemoRead<T> => ({ state: "missing", why });
const sure = <T>(value: T): MemoRead<T> => ({ state: "sure", value });
const check = <T>(value: T, why: MemoWhy, options: readonly T[] = [value]): MemoRead<T> => ({
	state: "check",
	value,
	options,
	why,
});

/** 昼と夜のどちらにも当てはまる時刻は、夜の営業時間とみなす */
const EVENING_FROM = 16 * 60;
const DAY_STARTS = 9 * 60;
/** どの項目にも当てはまらなくても、担当者へ示す必要の無い言葉 */
const FILLER =
	/^(?:お世話になって(?:い|お)り?ます|第[一二三1-3]希望|(?:ご|お)?(?:予約|電話|来店|新規|希望|お願い|願い|連絡|確認|席|名前|世話|大人|子ども|子供|子様)|こちら|それでは|では|はい|ええと?|えっと|あの|承知|かしこまり|よろしく|宜しく|いたし|致し|しま|ます|まし|です|でし|した|した|から|まで|より|入り|あり|あり|希望|受付|午前|午後|昼|夜|朝|夕方|の|は|に|で|が|を|と|も|た|て|さん|様|[\d\s:~→()・!?.-])*$/;

type Reader = { ctx: MemoContext; hearText: (text: string) => Hearing };

export function readBookingMemo(input: string, ctx: MemoContext): BookingMemo {
	const { store, nowMs } = ctx;
	const settings = {
		timeZone: store.timeZone,
		dayEndHour: store.dayEndHour,
		slotMinutes: store.slotMinutes,
		seatTypes: spokenSeatTypes(store.seatTypes),
		courses: spokenCourses(store.courses),
		facts: [],
	};
	const reader: Reader = {
		ctx,
		hearText: (text) => hear(text, { store: settings, nowMs, asking: "purpose", near: null }),
	};
	const lines = splitMemo(input);
	const names = memoNames(lines);
	const isRemark = ({ label }: MemoPiece) => label === "note" || label === "request";
	/** 氏名の中の漢数字（«三人様» ではなく «一人さん» のような名前）や曜日を、人数や日付と読まない */
	const withoutNames = (text: string) =>
		names.reduce((rest, { name }) => rest.replace(new RegExp(`${escape(name)}${HONORIFIC}`, "g"), "、"), text);
	let hasTimeRange = false;
	const speak = (piece: MemoPiece) => {
		const spoken = toSpoken({ ...piece, text: withoutNames(piece.text) });
		hasTimeRange ||= spoken.hasTimeRange;
		return spoken.text;
	};
	const join = (isWanted: (piece: MemoPiece) => boolean) =>
		lines
			.map(({ pieces }) => pieces.filter(isWanted).map(speak).join("、"))
			.filter((line) => line !== "")
			.join("。");
	const main = reader.hearText(join((piece) => !isRemark(piece)));
	const remarks = reader.hearText(join(isRemark));

	const date = readDate(main, ctx);
	const minute = readTime(main, date, hasTimeRange, ctx);
	const course = readCourse(main, lines, ctx);
	const seat = readSeat(main);
	const allergies = readAllergies(main, remarks);
	const { request, rest } = readRemarks(lines, reader, {
		names: names.map(({ name }) => name),
		allergies: allergies.state === "missing" ? [] : allergies.value,
		hasCourse: course.state !== "missing",
	});
	return {
		date,
		minute,
		party: readParty(main),
		name: readName(names, ctx),
		phone: readPhone(lines, main, ctx),
		course: course.state === "missing" && course.why === null ? readCourse(remarks, [], ctx) : course,
		seatTypeId: seat.state === "missing" ? readSeat(remarks) : seat,
		allergies,
		request,
		rest,
	};
}

// ---- 日付 --------------------------------------------------------------------

const DATE_WHY: Readonly<Record<DateWhy, MemoWhy>> = {
	which_week: "which_week",
	mismatch: "date_mismatch",
	after_midnight: "after_midnight",
	several: "several",
	too_wide: "date_too_wide",
	around: "around",
	not_this_month: "next_month",
	no_such_date: "no_such_date",
	past: "date_past",
};
/** どの週か・どの月かが分かる言葉。これが無い曜日は «直近の» と推定したもの */
const SAYS_WEEK = /\d日|\d\/\d|\d月|(?:^|[^毎])週|末|今度|こんど|第\d|最初|最後|最終/;
const SAYS_MONTH = /月|\d\/\d|\d日後/;

/** これより先の日付は、過ぎた日付の書き間違いのことがある（1 月に書いた «12/28»） */
const FAR_DAYS = 180;

function readDate({ date, text }: Hearing, { store, nowMs }: MemoContext): MemoRead<string> {
	if (date.kind === "none") return missing();
	if (date.kind === "invalid") return missing(DATE_WHY[date.why]);
	if (date.kind === "ambiguous") {
		if (date.options.length === 0) return missing(DATE_WHY[date.why]);
		return check(date.options[0], DATE_WHY[date.why], date.options);
	}
	const words = date.spans.map(({ start, end }) => text.plain.slice(start, end)).join("、");
	const today = voiceClock(nowMs, store).serviceDate;
	if (!/\d{4}/.test(words) && date.value > addDays(today, FAR_DAYS)) return check(date.value, "far_ahead");
	if (!date.isInferred) return sure(date.value);
	if (/曜|\([日月火水木金土]\)/.test(words) && !SAYS_WEEK.test(text.plain)) return check(date.value, "weekday_only");
	if (
		/\d日/.test(words) &&
		!SAYS_MONTH.test(words) &&
		!/来月|再来月|今月/.test(text.plain) &&
		date.value.slice(0, 7) !== today.slice(0, 7)
	)
		return check(date.value, "next_month");
	return sure(date.value);
}

// ---- 時刻 --------------------------------------------------------------------

function periodsOn(date: string, { store }: MemoContext): ServicePeriod[] {
	return periodsFor(store.periods, date, store.overrides[date] ?? [], {
		isHoliday: japaneseHolidayName(date) !== null,
		rule: store.holidayRule,
	});
}

function readTime(
	{ time }: Hearing,
	date: MemoRead<string>,
	hasTimeRange: boolean,
	ctx: MemoContext,
): MemoRead<number> {
	if (time.kind === "none" || time.kind === "invalid") return missing();
	const { slotMinutes } = ctx.store;
	const serviceDate = date.state === "missing" ? ctx.selectedDate : date.value;
	const periods = periodsOn(serviceDate, ctx);
	const resolve = (words: TimeWords): MemoRead<number> => {
		// 休業日は照合する営業時間が無い。店舗のふだんの営業時間で午前・午後を決める
		const hours = periods.length > 0 ? periods : usualPeriods(serviceDate, ctx);
		const resolved = resolveTime(words, hours, slotMinutes);
		if (resolved.kind === "outside") {
			// 深夜営業の無い店舗の «1 時» を、翌日の 1 時にしない
			const daytime = minutesOf(words).filter((minute) => minute >= DAY_STARTS && minute < 24 * 60);
			const value = daytime.length === 0 || daytime.includes(resolved.guess) ? resolved.guess : daytime[0];
			return check(value, "outside_hours", daytime.length > 1 ? daytime : [value]);
		}
		if (resolved.kind === "ambiguous") {
			const said = words.hour * 60 + words.minute;
			const value =
				resolved.why === "day_or_night"
					? (resolved.options.find((minute) => minute >= EVENING_FROM) ?? resolved.options[0])
					: [...resolved.options].sort(
							(a, b) => Math.abs((a % 720) - (said % 720)) - Math.abs((b % 720) - (said % 720)),
						)[0];
			return check(value, resolved.why, resolved.options);
		}
		if (words.about !== "exact") return check(resolved.minute, "around");
		// «19 時»«夜 7 時» は確か。«7 時» は営業時間と照合して夜とした値
		if (words.part === null && words.hour < 12) return check(resolved.minute, "by_hours");
		return sure(resolved.minute);
	};
	if (time.kind === "ambiguous") {
		const options = [
			...new Set(
				time.options.flatMap((words) => {
					const read = resolve(words);
					return read.state === "missing" ? [] : [read.value];
				}),
			),
		];
		return options.length === 0 ? missing() : check(options[0], "several", options);
	}
	const read = resolve(time.value);
	return hasTimeRange && read.state === "sure" ? check(read.value, "time_range") : read;
}

/** 定休日や臨時休業の日に、ほかの曜日の営業時間を借りる */
function usualPeriods(date: string, { store }: MemoContext): ServicePeriod[] {
	const weekday = dayOfWeek(date);
	const near = [...store.periods].sort(
		(a, b) => Number(b.daysOfWeek.includes(weekday)) - Number(a.daysOfWeek.includes(weekday)),
	);
	return near.filter(({ startMinute }, i) => near.findIndex((p) => p.startMinute === startMinute) === i);
}

// ---- 人数 --------------------------------------------------------------------

const PARTY_WHY: Readonly<Record<PartyWhy, MemoWhy>> = {
	range: "around",
	with_children: "with_children",
	with_speaker: "with_speaker",
	mismatch: "party_mismatch",
	several: "several",
	too_few: "several",
};
const partyOf = (words: PartyWords): MemoParty | null =>
	words.kind === "total" ? { partySize: words.partySize, childCount: words.childCount ?? 0 } : null;

const ABOUT = /^様?(?:くらい|ぐらい|ほど|前後|程度|位)/;

function readParty({ party, text }: Hearing): MemoRead<MemoParty> {
	if (party.kind === "none" || party.kind === "invalid") return missing();
	if (party.kind === "value") {
		const value = partyOf(party.value);
		if (!value) return missing();
		return party.spans.some(({ end }) => ABOUT.test(text.plain.slice(end))) ? check(value, "around") : sure(value);
	}
	const options = party.options.map(partyOf).filter((value): value is MemoParty => value !== null);
	if (options.length === 0) return missing();
	// 少なく見積もると、当日に席が足りない
	const [value] = [...options].sort((a, b) => b.partySize - a.partySize);
	return check(value, PARTY_WHY[party.why], options);
}

// ---- 氏名・電話番号 ------------------------------------------------------------

function readName(names: ReturnType<typeof memoNames>, { isSpoken }: MemoContext): MemoRead<string> {
	const [first] = names;
	if (!first) return missing();
	const options = names.map(({ name }) => name);
	if (options.length > 1) return check(first.name, "several", options);
	if (first.isGuessed) return check(first.name, "guessed_name");
	return isSpoken ? check(first.name, "spoken") : sure(first.name);
}

const PHONE_WHY: Readonly<Record<PhoneWhy, MemoWhy>> = {
	too_short: "phone_short",
	too_long: "phone_long",
	bad_prefix: "phone_prefix",
};

function readPhone(lines: readonly MemoLine[], main: Hearing, { isSpoken }: MemoContext): MemoRead<string> {
	const written = lines.flatMap((line) => [
		...line.phones,
		// «TEL 1234567» のように、市外局番や桁が足りない番号も «書かれていた» ことを伝える
		...line.pieces.filter(({ label }) => label === "phone").flatMap(({ text }) => digitsOf(text)),
	]);
	const numbers = [...new Set(written)];
	if (numbers.length === 0) {
		const { phone } = main;
		if (phone.kind === "value") return check(phone.value, "spoken");
		return missing(phone.kind === "invalid" ? PHONE_WHY[phone.why] : null);
	}
	const reads = numbers.map(readNumber);
	const [first] = reads;
	if (reads.length > 1) {
		return check(
			first.value,
			"several",
			reads.map(({ value }) => value),
		);
	}
	if (first.why) return check(first.value, first.why);
	return isSpoken ? check(first.value, "spoken") : sure(first.value);
}

const digitsOf = (text: string): string[] => {
	const digits = text.replace(/\D/g, "");
	return digits.length >= 4 ? [digits] : [];
};

function readNumber(number: string): { value: string; why: MemoWhy | null } {
	if (number.startsWith("+") && !number.startsWith("+81")) {
		return { value: number, why: /^\+[1-9]\d{7,14}$/.test(number) ? null : "phone_short" };
	}
	const digits = number.startsWith("+81") ? `0${number.slice(3).replace(/^0/, "")}` : number;
	const checked = checkJapanesePhone(digits);
	if (!checked.ok && digits.length < 10) return { value: digits, why: "phone_short" };
	return checked.ok ? { value: checked.e164, why: null } : { value: digits, why: PHONE_WHY[checked.why] };
}

// ---- コース・席・アレルギー ------------------------------------------------------

const priceOf = ({ label, text }: MemoPiece): number | null => {
	const found = /(\d{4,6})円?(?:の)?コース/.exec(text) ?? (label === "course" ? /(\d{4,6})/.exec(text) : null);
	return found ? Number(found[1]) : null;
};

function readCourse({ course }: Hearing, lines: readonly MemoLine[], { store }: MemoContext): MemoRead<string | null> {
	const idOf = (id: string) => (id === NO_COURSE ? null : id);
	if (course.kind === "value") return sure(idOf(course.value));
	if (course.kind === "ambiguous") {
		const options = course.options.map(idOf);
		return check(options[0], course.why === "several" ? "several" : "course_unclear", options);
	}
	// «5000円のコース»。金額だけでは、改定前の案内と取り違えることがある
	const price = lines
		.flatMap(({ pieces }) => pieces)
		.map(priceOf)
		.find((amount) => amount !== null);
	const priced = store.courses.filter(({ priceAmount }) => priceAmount !== null && priceAmount === price);
	if (priced.length > 0) {
		const options = priced.map(({ id }) => id);
		return check(options[0], "by_price", options);
	}
	return missing(price || (course.kind === "invalid" && course.why === "unknown") ? "unknown_course" : null);
}

function readSeat({ seat }: Hearing): MemoRead<string> {
	if (seat.kind === "value") return seat.value === ANY ? missing() : sure(seat.value);
	return seat.kind === "ambiguous" && seat.options.length > 0
		? check(seat.options[0], "several", seat.options)
		: missing();
}

function readAllergies(...hearings: readonly Hearing[]): MemoRead<readonly string[]> {
	const items = [...new Set(hearings.flatMap(({ allergies }) => allergies?.items ?? []))];
	return items.length > 0 ? check(items, "allergy") : missing();
}

// ---- 要望と、読み取らなかった文 ------------------------------------------------------

function readRemarks(
	lines: readonly MemoLine[],
	{ hearText }: Reader,
	known: { names: readonly string[]; allergies: readonly string[]; hasCourse: boolean },
): { request: MemoRead<string>; rest: string[] } {
	const requests: string[] = [];
	const rest: string[] = [];
	const isRead = ({ kind }: { kind: string }) => kind === "value" || kind === "ambiguous";
	const isFound = (piece: MemoPiece): boolean => {
		const { label, text } = piece;
		if (label === "name" || label === "phone") return true;
		if (known.names.some((name) => text.includes(name))) return true;
		if (known.allergies.length > 0 && (known.allergies.includes(text) || text === "アレルギー")) return true;
		if (known.hasCourse && priceOf(piece) !== null) return true;
		const { date, time, party, phone, seat, course, allergies } = hearText(toSpoken(piece).text);
		// 過去の日付のように «読んだが使えない» ものは、その項目の欄で伝える
		const isRefused = [date, time, party, phone].some(({ kind }) => kind !== "none");
		// «1人増えます» は、すでにある予約の話
		if (party.kind === "value" && party.value.kind === "delta") return false;
		return isRefused || isRead(seat) || isRead(course) || allergies !== null;
	};
	for (const piece of lines.flatMap(({ pieces }) => pieces)) {
		const { label, text } = piece;
		const company = companyIn(text, known.names);
		if (company !== null) rest.push(company);
		const wish = label === "request" ? text : label === null ? hearText(text).wish : null;
		if (wish !== null) requests.push(wish);
		else if (label === "note") rest.push(text);
		else if (
			label === "allergy" ? hearText(toSpoken(piece).text).allergies === null : !isFound(piece) && !FILLER.test(text)
		)
			rest.push(label === "allergy" ? `アレルギー: ${text}` : text);
	}
	const request = [...new Set(requests)].join("、");
	return { request: request === "" ? missing() : sure(request), rest: [...new Set(rest)] };
}

/** «見本商事の田中様» の会社名。氏名の欄には入れず、担当者へ示す */
function companyIn(text: string, names: readonly string[]): string | null {
	const name = names.find((known) => text.includes(known));
	const before = name === undefined ? "" : text.slice(0, text.indexOf(name)).replace(/の$/, "");
	return COMPANY.test(before) ? before : null;
}

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
