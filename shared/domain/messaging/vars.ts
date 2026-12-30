import type { MessageLanguage, MessageVars } from "./types";

/** #2194 予約の中身を、客の言語の文字にする。時刻は店の時刻（海外の客の端末の時刻で出さない） */
const LOCALE: Readonly<Record<MessageLanguage, string>> = {
	ja: "ja-JP",
	en: "en-US",
	"zh-Hant": "zh-TW",
	"zh-Hans": "zh-CN",
	ko: "ko-KR",
};
type Labels = {
	party: (n: number) => string;
	guest: string;
	rows: { dateTime: string; party: string; course: string; code: string };
	separator: string;
};
const LABELS: Readonly<Record<MessageLanguage, Labels>> = {
	ja: {
		party: (n) => `${n}名様`,
		guest: "お客",
		rows: { dateTime: "日時", party: "人数", course: "コース", code: "予約番号" },
		separator: "：",
	},
	en: {
		party: (n) => `${n} ${n === 1 ? "guest" : "guests"}`,
		guest: "guest",
		rows: { dateTime: "Date and time", party: "Party", course: "Course", code: "Booking number" },
		separator: ": ",
	},
	"zh-Hant": {
		party: (n) => `${n} 位`,
		guest: "貴賓",
		rows: { dateTime: "日期時間", party: "人數", course: "套餐", code: "訂位編號" },
		separator: "：",
	},
	"zh-Hans": {
		party: (n) => `${n} 位`,
		guest: "贵宾",
		rows: { dateTime: "日期时间", party: "人数", course: "套餐", code: "预订编号" },
		separator: "：",
	},
	ko: {
		party: (n) => `${n}명`,
		guest: "고객",
		rows: { dateTime: "일시", party: "인원", course: "코스", code: "예약 번호" },
		separator: ": ",
	},
};

export function formatMessageTime(ms: number, timeZone: string, language: MessageLanguage): string {
	const parts = (options: Intl.DateTimeFormatOptions) =>
		new Intl.DateTimeFormat(LOCALE[language], { timeZone, ...options }).format(new Date(ms));
	const date = parts({ month: language === "en" ? "short" : "long", day: "numeric", weekday: "short" });
	const time = parts({ hour: "numeric", minute: "2-digit", hourCycle: "h23" });
	return language === "en" ? `${date}, ${time}` : `${date} ${time}`;
}

export type MessageFacts = {
	guestName: string | null;
	storeName: string;
	storePhone: string | null;
	storeAddress: string | null;
	timeZone: string;
	startMs: number | null;
	partySize: number | null;
	courseNames: readonly string[];
	code: string | null;
	url: string | null;
	deadlineMs?: number | null;
	/** 通貨の記号まで付いた文字 */
	amount?: string | null;
};

export function messageVars(facts: MessageFacts, language: MessageLanguage): MessageVars {
	const labels = LABELS[language];
	const timeOf = (ms: number) => formatMessageTime(ms, facts.timeZone, language);
	const dateTime = facts.startMs === null ? "" : timeOf(facts.startMs);
	const party = facts.partySize === null ? "" : labels.party(facts.partySize);
	const course = facts.courseNames.join(language === "en" ? ", " : "、");
	const code = facts.code ?? "";
	const values = { dateTime, party, course, code };
	const details = (Object.keys(labels.rows) as (keyof Labels["rows"])[])
		.filter((key) => values[key] !== "")
		.map((key) => `${labels.rows[key]}${labels.separator}${values[key]}`)
		.join("\n");
	return {
		...values,
		details,
		guest: facts.guestName?.trim() || labels.guest,
		store: facts.storeName,
		storePhone: facts.storePhone ?? "",
		storeAddress: facts.storeAddress ?? "",
		url: facts.url ?? "",
		deadline: facts.deadlineMs ? timeOf(facts.deadlineMs) : "",
		amount: facts.amount ?? "",
	};
}
