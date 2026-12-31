/**
 * #2194 客が予約する画面（一般向けアプリ・ブラウザの予約ページ）が使う計算。
 *
 * 【設計】2 つの画面は部品が違う（ネイティブと DOM）が、«どの時刻を先に見せるか・何画面で終わるか» は同じでないと、
 * 同じ店なのに案内が食い違う。空席の判定そのものは API が返した答えだけを使い、ここでは並べ替えと言い換えしかしない。
 */

import type { GuestReason } from "../contracts/errors";
import { cutText } from "./storableText";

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

/** Outlook.com の予定表。空白を + で渡すと、題名と説明に + がそのまま表示される */
export function outlookCalendarUrl(entry: CalendarEntry): string {
	const query = new URLSearchParams({
		path: "/calendar/action/compose",
		rru: "addevent",
		subject: entry.title,
		startdt: new Date(entry.startMs).toISOString(),
		enddt: new Date(entry.endMs).toISOString(),
		body: entry.details,
	});
	if (entry.location) query.set("location", entry.location);
	return `https://outlook.live.com/calendar/0/deeplink/compose?${query.toString().replace(/\+/g, "%20")}`;
}

// ==== 受けられない理由 ====

/** 客に見せる 1 文の種類。文そのものは、画面が言語ごとに持つ（店の中の事情は API が返さない） */
export type GuestProblem =
	| "Full"
	| "Party"
	| "Late"
	| "Far"
	| "Closed"
	| "Course"
	| "Deadline"
	| "Gone"
	| "Consent"
	| "Limit"
	| "Coupon"
	| "Email"
	| "Other";
/** ログインしていないお客様の予約に、メールアドレスが無い（#2267） */
export const GUEST_EMAIL_REQUIRED = "GUEST_EMAIL_REQUIRED";
const PROBLEM_OF: Record<GuestReason, GuestProblem> = {
	full: "Full",
	web_closed: "Late",
	party_out_of_range: "Party",
	too_far: "Far",
	too_late: "Late",
	closed_day: "Closed",
	outside_hours: "Closed",
	course_unavailable: "Course",
	course_cutoff: "Course",
	course_sold_out: "Course",
	no_table_for_party: "Party",
	change_deadline_passed: "Deadline",
	invalid_transition: "Gone",
	unavailable: "Other",
};
/** 空きではなく、予約のしかたで断るもの */
const REFUSAL_OF: Record<string, GuestProblem> = {
	NEW_CONSENT_REQUIRED: "Consent",
	/** 同じ人の仮押さえ・これからの予約・待ちの件数が上限。もう一度押しても通らない */
	GUEST_LIMIT_REACHED: "Limit",
	COUPON_NOT_USABLE: "Coupon",
	/** 画面は、メールアドレスの欄に誤りを表示する */
	[GUEST_EMAIL_REQUIRED]: "Email",
};
/** API の断りの言葉から。通信やサーバーの失敗など、予約の理由でないものは null */
export const guestProblemOf = (code: string | null | undefined): GuestProblem | null =>
	PROBLEM_OF[code as GuestReason] ?? REFUSAL_OF[code ?? ""] ?? null;

// ==== クーポン ====

/** その来店日に使えるもの。API は、まだ始まっていないものも返す */
export const couponsOn = <T extends { validFrom: string; validUntil: string }>(
	coupons: readonly T[],
	date: string,
): T[] => coupons.filter(({ validFrom, validUntil }) => validFrom <= date && date <= validUntil);

// ==== 連絡先 ====

/** 国番号の選択肢。並びは来日の多い順。ここに無い国の人は、+ から打てば通る */
export const DIAL_CODES = [
	{ region: "JP", code: "81" },
	{ region: "KR", code: "82" },
	{ region: "TW", code: "886" },
	{ region: "CN", code: "86" },
	{ region: "HK", code: "852" },
	{ region: "US", code: "1" },
	{ region: "TH", code: "66" },
	{ region: "AU", code: "61" },
	{ region: "SG", code: "65" },
	{ region: "PH", code: "63" },
	{ region: "VN", code: "84" },
	{ region: "ID", code: "62" },
	{ region: "MY", code: "60" },
	{ region: "GB", code: "44" },
	{ region: "FR", code: "33" },
	{ region: "DE", code: "49" },
	{ region: "IN", code: "91" },
	{ region: "ES", code: "34" },
	{ region: "AE", code: "971" },
	{ region: "SA", code: "966" },
] as const;
export type DialRegion = (typeof DIAL_CODES)[number]["region"];

/** 打たれた番号を E.164 に。国内の «0 から» は、国番号を付けるときに 0 を落とす */
export function toPhoneE164(region: DialRegion, input: string): string | null {
	const text = input.normalize("NFKC").replace(/[^\d+]/g, "");
	if (text.startsWith("+")) return /^\+[1-9]\d{7,14}$/.test(text) ? text : null;
	const local = text.replace(/^0/, "");
	// 日本は携帯・IP 電話が 11 桁、固定電話が 10 桁。1 桁足りない番号へ確認の連絡を送らないように、ここで止める
	if (region === "JP" ? !/^(?:[5789]0\d{8}|(?![5789]0)[1-9]\d{8})$/.test(local) : !/^\d{6,12}$/.test(local))
		return null;
	const { code } = DIAL_CODES.find((item) => item.region === region)!;
	return /^\+[1-9]\d{7,14}$/.test(`+${code}${local}`) ? `+${code}${local}` : null;
}
/** 保存した番号を、選択肢と欄に戻す */
export function splitPhone(e164: string): { region: DialRegion; local: string } | null {
	const found = [...DIAL_CODES]
		.sort((a, b) => b.code.length - a.code.length)
		.find(({ code }) => e164.startsWith(`+${code}`));
	if (!found) return null;
	const rest = e164.slice(found.code.length + 1);
	return { region: found.region, local: found.region === "JP" ? `0${rest}` : rest };
}

const EMAIL = /^(?!\.)(?!.*\.\.)[A-Z0-9_'+\-.]*[A-Z0-9_+-]@(?:[A-Z0-9][A-Z0-9-]*\.)+[A-Z]{2,}$/i;
/**
 * メールアドレスの形式。届くかどうかは、送ってみないと分からない。
 *
 * #2267 【設計】画面と契約（shared/contracts の guestEmailSchema）が同じ関数を使う。画面の検査のほうが緩いと、
 * 画面を通った予約の登録が、API で全体ごと断られる（通信が切れている間の登録では、電話を切った後に分かる）
 */
export const isEmail = (text: string): boolean => EMAIL.test(text);
/** 入力欄の値。前後の空白は、送るときに落とす */
export const isEmailLike = (text: string): boolean => isEmail(text.trim());

/**
 * 表示が義務の 8 品目。店の台帳には日本語で残すので、客の言語が何でも値はこの日本語にする。
 * ここに無いものは、客の書いたまま足す。
 */
export const ALLERGENS = {
	shrimp: "えび",
	crab: "かに",
	walnut: "くるみ",
	wheat: "小麦",
	buckwheat: "そば",
	egg: "卵",
	milk: "乳",
	peanut: "落花生",
} as const;
export type Allergen = keyof typeof ALLERGENS;
export const ALLERGEN_KEYS = Object.keys(ALLERGENS) as Allergen[];
/** 選んだ品と、書き足した品を 1 本にする。同じものを 2 回書かない */
export const toAllergyList = (chosen: readonly Allergen[], others: string): string[] => [
	...new Set([
		...chosen.map((key) => ALLERGENS[key]),
		...others
			.split(/[、,，\n]/)
			.map((item) => cutText(item.trim(), 100))
			.filter(Boolean),
	]),
];

/** 利用の目的。店が用意を変えるもの（皿の字・席の場所）だけを聞く。値は台帳に出る日本語 */
export const OCCASIONS = {
	birthday: "誕生日",
	anniversary: "記念日",
	business: "会食・接待",
	family: "家族の集まり",
} as const;
export type Occasion = keyof typeof OCCASIONS;
export const OCCASION_KEYS = Object.keys(OCCASIONS) as Occasion[];

// ==== 時刻の見せ方 ====

/** 25:30 は店の中の数え方。客には «翌 1:30» と伝えるので、日をまたいだかと 24 時までの時刻に分ける */
export function guestClock(minute: number): { clock: string; isNextDay: boolean } {
	const rest = minute % 1440;
	return {
		clock: `${Math.floor(rest / 60)}:${String(rest % 60).padStart(2, "0")}`,
		isNextDay: minute >= 1440,
	};
}

// ==== 予約ページの URL ====

/**
 * `/r/:key` に付ける条件。作る側（店のリンクと QR・一般向けアプリ・系列店の案内）と読む側が、必ずここを通す。
 * 短い名前にするのは、QR の目を粗くして紙に刷っても読めるようにするため。
 */
export type BookingLink = {
	/** 店が作った予約リンクの識別コード（`booking.entry_links.code`） */
	entryCode?: string | null;
	/** 予約のもとになった投稿 */
	dishMediaId?: string | null;
	/** 満席の案内で回ってきた元の店 */
	fromStoreId?: string | null;
	/** 店のサイトに置いた «予約する» から来た */
	isFromStoreSite?: boolean;
	date?: string | null;
	/** 0 時からの分 */
	minute?: number | null;
	partySize?: number | null;
	/** ja / en / zh-Hant / zh-Hans / ko。省くと端末の言語 */
	language?: string | null;
};
export function bookingLinkPath(key: string, link: BookingLink = {}): string {
	const query = new URLSearchParams();
	const set = (name: string, value: string | number | null | undefined) => {
		if (value !== null && value !== undefined && value !== "") query.set(name, String(value));
	};
	set("e", link.entryCode);
	set("post", link.dishMediaId);
	set("from", link.fromStoreId);
	set("site", link.isFromStoreSite ? 1 : null);
	set("date", link.date);
	set("time", link.minute);
	set("party", link.partySize);
	set("lang", link.language);
	const text = query.toString();
	return `/r/${encodeURIComponent(key)}${text ? `?${text}` : ""}`;
}
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
/** 手で書き換えた・途中で切れた値は «無かった» ことにする。リンクが壊れていても、店の予約はできるように */
export function readBookingLink(search: string): Required<Omit<BookingLink, "language">> {
	const query = new URLSearchParams(search);
	const text = (name: string, pattern: RegExp) => {
		const value = query.get(name);
		return value !== null && pattern.test(value) ? value : null;
	};
	const number = (name: string, max: number) => {
		const value = text(name, /^\d{1,4}$/);
		return value !== null && Number(value) <= max ? Number(value) : null;
	};
	return {
		entryCode: text("e", /^[a-z0-9]{4,20}$/),
		dishMediaId: text("post", UUID),
		fromStoreId: text("from", UUID),
		isFromStoreSite: query.get("site") === "1",
		date: text("date", /^\d{4}-\d{2}-\d{2}$/),
		minute: number("time", 2160),
		partySize: number("party", 1000) || null,
	};
}
