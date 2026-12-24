/**
 * #2194 数字・日付・時刻の読み。
 *
 * 【設計】
 * - 画面の文（7時・8日）と読み上げの文（ナナジ・ヨウカ）を、同じ値から同時に作る。読み上げの部品に
 *   «7時» を渡すと «シチジ» と読むことがあり、電話では «イチジ» と区別が付かない。
 * - 日付には必ず曜日を添える。«ヨッカ» と «ヨウカ» を聞き違えても、曜日で気づける。
 */
import { addDays, dayOfWeek } from "../serviceDate";
import type { Spoken } from "./types";

type Part = Spoken | string | number;

const DIGITS = ["ゼロ", "イチ", "ニー", "サン", "ヨン", "ゴー", "ロク", "ナナ", "ハチ", "キュー"];

/** 1 〜 99 */
function readNumber(n: number): string {
	const units = ["", "イチ", "ニ", "サン", "ヨン", "ゴ", "ロク", "ナナ", "ハチ", "キュウ"];
	const tens = Math.floor(n / 10);
	return `${tens === 0 ? "" : `${tens === 1 ? "" : units[tens]}ジュウ`}${units[n % 10]}`;
}

/** 文の部品をつなぐ。数はそのまま読ませず、読みを付けてから渡す */
export function say(strings: TemplateStringsArray, ...parts: readonly Part[]): Spoken {
	let text = strings[0];
	let speech = strings[0];
	parts.forEach((part, i) => {
		const spoken =
			typeof part === "object"
				? part
				: { text: String(part), speech: typeof part === "number" ? readNumber(part) : part };
		text += spoken.text + strings[i + 1];
		speech += spoken.speech + strings[i + 1];
	});
	return { text, speech };
}

export const EMPTY: Spoken = { text: "", speech: "" };

export function joinSpoken(parts: readonly Spoken[], separator = ""): Spoken {
	const used = parts.filter((part) => part.text !== "");
	return { text: used.map((p) => p.text).join(separator), speech: used.map((p) => p.speech).join(separator) };
}

const MONTHS = ["イチ", "ニ", "サン", "シ", "ゴ", "ロク", "ナナ", "ハチ", "ク", "ジュウ", "ジュウイチ", "ジュウニ"];
const DAYS: Readonly<Record<number, string>> = {
	1: "ツイタチ",
	2: "フツカ",
	3: "ミッカ",
	4: "ヨッカ",
	5: "イツカ",
	6: "ムイカ",
	7: "ナノカ",
	8: "ヨウカ",
	9: "ココノカ",
	10: "トオカ",
	14: "ジュウヨッカ",
	19: "ジュウクニチ",
	20: "ハツカ",
	24: "ニジュウヨッカ",
	29: "ニジュウクニチ",
};
const WEEKDAYS: readonly (readonly [string, string])[] = [
	["日", "ニチヨウビ"],
	["月", "ゲツヨウビ"],
	["火", "カヨウビ"],
	["水", "スイヨウビ"],
	["木", "モクヨウビ"],
	["金", "キンヨウビ"],
	["土", "ドヨウビ"],
];

function monthDay(date: string): Spoken {
	const [, month, day] = date.split("-").map(Number);
	return {
		text: `${month}月${day}日`,
		speech: `${MONTHS[month - 1]}ガツ、${DAYS[day] ?? `${readNumber(day)}ニチ`}`,
	};
}

/** «1月9日、土曜日» */
export function dateWords(date: string): Spoken {
	const [text, speech] = WEEKDAYS[dayOfWeek(date)];
	return say`${monthDay(date)}、${{ text: `${text}曜日`, speech }}`;
}

export function weekdayWords(weekday: number): Spoken {
	const [text, speech] = WEEKDAYS[weekday];
	return { text: `${text}曜日`, speech };
}

const HOURS = [
	"レイ",
	"イチ",
	"ニ",
	"サン",
	"ヨ",
	"ゴ",
	"ロク",
	"ナナ",
	"ハチ",
	"ク",
	"ジュウ",
	"ジュウイチ",
	"ジュウニ",
];
const MINUTE_TENS: Readonly<Record<number, string>> = {
	1: "ジュップン",
	2: "ニジュップン",
	4: "ヨンジュップン",
	5: "ゴジュップン",
};
const MINUTE_ONES = [
	"",
	"イップン",
	"ニフン",
	"サンプン",
	"ヨンプン",
	"ゴフン",
	"ロップン",
	"ナナフン",
	"ハップン",
	"キュウフン",
];

/** «夜の7時半»。朝昼夜を必ず付ける（«7時» だけでは朝か夜か伝わらない） */
export function timeWords(minute: number): Spoken {
	const hour24 = Math.floor(minute / 60) % 24;
	const m = minute % 60;
	const isLate = minute >= 1440 || hour24 < 4;
	const [text, speech] = isLate
		? ["深夜", "シンヤ"]
		: hour24 < 11
			? ["朝", "アサ"]
			: hour24 < 16
				? ["お昼", "オヒル"]
				: hour24 < 18
					? ["夕方", "ユウガタ"]
					: ["夜", "ヨル"];
	const hour = hour24 === 12 ? 12 : hour24 % 12;
	const minuteWords: Spoken =
		m === 0
			? EMPTY
			: m === 30
				? { text: "半", speech: "ハン" }
				: {
						text: `${m}分`,
						speech:
							m % 10 === 0 ? MINUTE_TENS[m / 10] : `${m < 10 ? "" : readNumber(m - (m % 10))}${MINUTE_ONES[m % 10]}`,
					};
	return say`${{ text, speech }}の${{ text: `${hour}時`, speech: `${HOURS[hour]}ジ` }}${minuteWords}`;
}

/** 日付と時刻。日付が変わった後の枠は、暦の日付も言う（営業日だけだと 1 日ずれて来店する） */
export function dateTimeWords(date: string, minute: number): Spoken {
	const main = say`${dateWords(date)}、${timeWords(minute)}`;
	return minute < 1440 ? main : say`${main}（日付が変わって${dateWords(addDays(date, 1))}）`;
}

const people = (n: number): Spoken => ({ text: `${n}名様`, speech: `${readNumber(n)}メイサマ` });

/** «4名様»«大人3名様、お子さま1名様» */
export function partyWords(partySize: number, childCount: number | null): Spoken {
	if (!childCount) return people(partySize);
	const adults = partySize - childCount;
	const children = say`お子さま${people(childCount)}`;
	return adults > 0 ? say`大人${people(adults)}、${children}` : children;
}

/** 1 桁ずつ。画面は «1234»、読み上げは «イチ、ニー、サン、ヨン» */
export function digitWords(digits: string): Spoken {
	return { text: digits, speech: [...digits].map((d) => DIGITS[Number(d)]).join("、") };
}

/** 番号の全桁。日本の番号は «090-1234-5678» の切れ目で読む */
export function phoneWords(digits: string): Spoken {
	const groups =
		digits.length === 11
			? [digits.slice(0, 3), digits.slice(3, 7), digits.slice(7)]
			: digits.length === 10 && /^0[36]/.test(digits)
				? [digits.slice(0, 2), digits.slice(2, 6), digits.slice(6)]
				: digits.length === 10
					? [digits.slice(0, 3), digits.slice(3, 6), digits.slice(6)]
					: (digits.match(/.{1,4}/g) ?? [digits]);
	return joinSpoken(groups.map(digitWords), "-");
}

/** «夜の6時、または夜の8時半» */
export function eitherWords(options: readonly Spoken[]): Spoken {
	if (options.length <= 1) return options[0] ?? EMPTY;
	return say`${joinSpoken(options.slice(0, -1), "、")}、または${options[options.length - 1]}`;
}
