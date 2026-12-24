/**
 * #2194 客が予約する画面（一般向けアプリ・ブラウザの予約ページ）が使う計算。
 *
 * 【設計】2 つの画面は部品が違う（ネイティブと DOM）が、«どの時刻を先に見せるか・何画面で終わるか» は同じでないと、
 * 同じ店なのに案内が食い違う。空席の判定そのものは API が返した答えだけを使い、ここでは並べ替えと言い換えしかしない。
 */

const MINUTE = 60_000;

// ==== 空き時刻 ====

export type SlotLike = { startMs: number; minute: number; isAvailable: boolean };

/** 昼と夜の分かれ目（16 時）。昼から通しで開く店でも、時刻の壁にならないように 2 つに分ける */
const DINNER_FROM = 16 * 60;
export type MealSlots<S extends SlotLike> = { meal: "lunch" | "dinner"; slots: readonly S[] };

/** 空いている時刻だけを、昼と夜に分ける。空きの無い側は出さない */
export function openSlotsByMeal<S extends SlotLike>(slots: readonly S[]): MealSlots<S>[] {
	const open = slots.filter((slot) => slot.isAvailable);
	const meals: MealSlots<S>[] = [
		{ meal: "lunch", slots: open.filter((slot) => slot.minute < DINNER_FROM) },
		{ meal: "dinner", slots: open.filter((slot) => slot.minute >= DINNER_FROM) },
	];
	return meals.filter((group) => group.slots.length > 0);
}

/** 入りたかった時刻に近い空き。近い順に選んでから、時刻の順に並べて返す */
export function nearestOpenSlots<S extends SlotLike>(slots: readonly S[], minute: number, count: number): S[] {
	return slots
		.filter((slot) => slot.isAvailable)
		.sort((a, b) => Math.abs(a.minute - minute) - Math.abs(b.minute - minute) || a.minute - b.minute)
		.slice(0, count)
		.sort((a, b) => a.minute - b.minute);
}

/** 何も選んでいない人に、まず見せる時刻。多くの店で一番埋まる夕食の頃を中心にする */
export const USUAL_MINUTE = 19 * 60;

// ==== 画面の順番 ====

export type CourseLike = { minParty: number; maxParty: number };
export const coursesForParty = <C extends CourseLike>(courses: readonly C[], partySize: number): C[] =>
	courses.filter((course) => partySize >= course.minParty && partySize <= course.maxParty);

export const BOOKING_STEPS = ["time", "course", "contact"] as const;
export type BookingStep = (typeof BOOKING_STEPS)[number];
/** 選ぶものが無い店では «席かコース» の画面を出さない。1 つしか無い席の種類は、選ばせても答えが同じ */
export function bookingSteps(
	page: { courses: readonly CourseLike[]; seatTypes: readonly unknown[] },
	partySize: number,
): BookingStep[] {
	const hasChoice = coursesForParty(page.courses, partySize).length > 0 || page.seatTypes.length > 1;
	return BOOKING_STEPS.filter((step) => step !== "course" || hasChoice);
}

/** 人数を店の範囲に収める。前に選んだ人数が、別の店では受けられないことがある */
export const clampParty = (partySize: number, page: { minParty: number; maxParty: number }): number =>
	Math.min(Math.max(partySize, page.minParty), page.maxParty);

// ==== 仮押さえの残り ====

/** 残り 2 分を切ったら色を変える。残り 9 分から急かすと、読む前に離れてしまう */
const HURRY_MS = 2 * MINUTE;
export type Remaining = { isOver: boolean; isShort: boolean; minutes: number; seconds: number };
export function remainingUntil(expiresMs: number, nowMs: number): Remaining {
	const left = Math.max(0, Math.ceil((expiresMs - nowMs) / 1000));
	return {
		isOver: left === 0,
		isShort: left * 1000 <= HURRY_MS,
		minutes: Math.floor(left / 60),
		seconds: left % 60,
	};
}

// ==== カレンダーに足す ====

export type CalendarEntry = {
	/** 同じ予約を 2 回足しても増えないように、予約ごとに同じ値を渡す */
	uid: string;
	title: string;
	startMs: number;
	endMs: number;
	location: string | null;
	details: string;
};

const utcStamp = (ms: number) =>
	new Date(ms)
		.toISOString()
		.replace(/[-:]/g, "")
		.replace(/\.\d{3}/, "");
const escapeIcs = (text: string) => text.replace(/[\\;,]/g, "\\$&").replace(/\r?\n/g, "\\n");
/** 1 行 75 オクテットまで（RFC 5545）。日本語は 1 字 3 オクテットなので、字の数では数えられない */
function foldIcs(line: string): string {
	const rows: string[] = [];
	let row = "";
	let octets = 0;
	for (const char of line) {
		const point = char.codePointAt(0) ?? 0;
		const size = point < 0x80 ? 1 : point < 0x800 ? 2 : point < 0x10000 ? 3 : 4;
		if (octets + size > 74) {
			rows.push(row);
			row = "";
			octets = 0;
		}
		row += char;
		octets += size;
	}
	return [...rows, row].join("\r\n ");
}

/** 端末のカレンダーが読むファイル。時刻は UTC で書く（店の時刻帯の定義を持ち込まなくて済む） */
export function toIcs(entry: CalendarEntry, nowMs: number): string {
	const lines = [
		"BEGIN:VCALENDAR",
		"VERSION:2.0",
		"PRODID:-//nanitabeyo//booking//JA",
		"METHOD:PUBLISH",
		"BEGIN:VEVENT",
		`UID:${escapeIcs(entry.uid)}`,
		`DTSTAMP:${utcStamp(nowMs)}`,
		`DTSTART:${utcStamp(entry.startMs)}`,
		`DTEND:${utcStamp(entry.endMs)}`,
		`SUMMARY:${escapeIcs(entry.title)}`,
		...(entry.location ? [`LOCATION:${escapeIcs(entry.location)}`] : []),
		`DESCRIPTION:${escapeIcs(entry.details)}`,
		"END:VEVENT",
		"END:VCALENDAR",
	];
	return `${lines.map(foldIcs).join("\r\n")}\r\n`;
}

export function googleCalendarUrl(entry: CalendarEntry): string {
	const query = new URLSearchParams({
		action: "TEMPLATE",
		text: entry.title,
		dates: `${utcStamp(entry.startMs)}/${utcStamp(entry.endMs)}`,
		details: entry.details,
	});
	if (entry.location) query.set("location", entry.location);
	return `https://calendar.google.com/calendar/render?${query.toString()}`;
}
