/**
 * #2194 «何時» を聞き取る。
 *
 * 【設計】
 * - 聞き取り（hearTime）と、何時のことか決めること（resolveTime）を分ける。«7 時» が昼か夜かは、
 *   その日の受付時間が分かるまで決まらない。日付が後から決まる会話でも、言い方のまま持っておける。
 * - 昼も夜も合うとき・枠の刻みに無いとき・«7 時すぎ» のように幅があるときは、候補を返して聞き返す。
 * - 25 時は翌 1 時。分は営業日の 0:00 から数えるので 1500 になる（serviceDate.ts と同じ）。
 */
import type { ServicePeriod } from "../availability";
import { startMinutesOf } from "../availability";
import type { Heard } from "./hearDate";
import type { DayPart, TimeWords } from "./types";
import { ENDS_BARE, settle, type Mention, type SpeechText } from "./text";

const PART_WORDS: readonly (readonly [RegExp, DayPart])[] = [
	[/深夜|しんや|夜中|よなか|未明|真夜中/, "late"],
	[/午前|ごぜん|am/, "am"],
	[/午後|ごご|pm/, "pm"],
	[/朝|(?:^|[のに、])あさ(?!って)/, "morning"],
	[/昼|ひる|らんち/, "noon"],
	[/夕方|ゆうがた|夕刻/, "evening"],
	[/夜|よる|晩|でぃなー|夕食|夕飯/, "night"],
];
const PART =
	"(?:深夜|しんや|夜中|よなか|未明|午前|ごぜん|午後|ごご|am|pm|朝|あさ|お?昼|お?ひる|夕方|ゆうがた|夜|よる|晩|らんち|でぃなー|夕食|夕飯)";

function partOf(text: string): DayPart | null {
	return PART_WORDS.find(([pattern]) => pattern.test(text))?.[1] ?? null;
}

const isSameWords = (a: TimeWords, b: TimeWords) =>
	a.hour === b.hour && a.minute === b.minute && a.part === b.part && a.about === b.about;

type TimeMention = Mention<TimeWords>;

const CLOCK = new RegExp(
	`(${PART}の?)?(\\d{1,2})(?:時(?!間)(?:(半)|(\\d{1,2}(?=分)|\\d{2}(?=$|[。でに]|から|ころ|ごろ|頃|くらい|ぐらい|、(?!\\d)))分?)?|:(\\d{2}))((?:ちょっと|ちょい|少し|すこし)?前(?!後))?(ちょうど|ぴったり|ころ|ごろ|頃|くらい|ぐらい|あたり|辺り|を?(?:ちょっと|ちょい|少し|すこし)?(?:過ぎ|すぎ|回っ|まわっ)|以降|いこう|以前|より(?:も|は)?(?:ちょっと|少し)?(?:後|あと|遅|前|まえ|早)|から(?:後|あと)|前後|まえ|まで|台|だい)?`,
	"g",
);

/** 文の中の時刻を全部。言い換えを確かめるとき（gate.ts）にも使う */
export function timeMentions(text: SpeechText): TimeMention[] {
	const { plain } = text;
	const found: TimeMention[] = [];
	for (const m of plain.matchAll(CLOCK)) {
		const hour = Number(m[2]);
		const minute = m[3] ? 30 : Number(m[4] ?? m[5] ?? 0);
		if (hour > 30 || minute > 59) continue;
		const start = m.index!;
		// «7 時に間に合う» の後ろや «19 時 30 分前» のように、分の前に «前» が付くと引き算になる
		const isBeforeHour = m[6] !== undefined && m[4] !== undefined;
		const total = isBeforeHour ? hour * 60 - minute : hour * 60 + minute;
		const tail = m[7] ?? "";
		const about: TimeWords["about"] =
			m[6] && !isBeforeHour
				? "before"
				: /過ぎ|すぎ|回|まわ|以降|いこう|後$|あと|遅/.test(tail) && tail !== "前後"
					? "after"
					: /以前|まえ|まで|より.*(?:前|早)/.test(tail)
						? "before"
						: /ごろ|ころ|頃|くらい|ぐらい|あたり|辺り|前後|台|だい/.test(tail)
							? "around"
							: "exact";
		found.push({
			value: { hour: Math.floor(total / 60), minute: total % 60, part: m[1] ? partOf(m[1]) : null, about },
			start,
			end: start + m[0].length,
		});
	}
	// «1/15 18:30 2名» を «1830» と書く人がいる。予約番号や金額ではなく、日付か人数と並んでいるときだけ
	if (found.length === 0 && /[日曜人名]/.test(plain) && !/番号|こーど|桁/.test(plain)) {
		for (const m of plain.matchAll(/(^|[^\d:/-])(1\d|2[0-3])([0-5][05])(?=$|[、。]|に|で|から|の)/g)) {
			const start = m.index! + m[1].length;
			const value: TimeWords = { hour: Number(m[2]), minute: Number(m[3]), part: null, about: "exact" };
			found.push({ value, start, end: start + 4 });
		}
	}
	// «7、8 時»«7 か 8 時»。後ろの 8 時だけを取ると、決めていないことを決めてしまう
	for (const m of plain.matchAll(/(^|[^\d:/時])(\d{1,2})(?:、|,|~|-|か|から)(\d{1,2})時(?!間)/g)) {
		const start = m.index! + m[1].length;
		const next = found.find((f) => f.value.hour === Number(m[3]) && f.start >= start && f.start < start + m[0].length);
		if (next && Number(m[3]) === Number(m[2]) + 1) {
			found.push({ value: { ...next.value, hour: Number(m[2]), minute: 0 }, start, end: start + m[2].length });
		}
	}
	for (const m of plain.matchAll(/正午|しょうご/g)) {
		found.push({
			value: { hour: 12, minute: 0, part: "noon", about: "exact" },
			start: m.index!,
			end: m.index! + m[0].length,
		});
	}
	found.sort((a, b) => a.start - b.start);
	// «夜の、できれば 8 時»«ディナーで、7 時» のように離れて言われた時間帯は、最初の時刻に付ける
	const first = found[0];
	if (first && first.value.part === null && first.value.hour <= 12) {
		const before = partOf(plain.slice(0, first.start).replace(/今夜|今晩|昨夜|昨晩/g, "夜"));
		if (before) found[0] = { ...first, value: { ...first.value, part: before } };
		else if (/^(?:の|、)*(?:夜|よる)/.test(plain.slice(first.end))) {
			found[0] = { ...first, value: { ...first.value, part: "night" } };
		}
	}
	return found;
}

const BARE_TIME = new RegExp(`^、?(?:夜|よる|昼|朝|夕方)?の?(\\d{1,2})(半)?(?=${ENDS_BARE}|ごろ|くらい|ぐらい)`);

export type TimeWhy = "several" | "range";

export type HearTimeOptions = {
	/** いま時刻を聞いている（«7» だけでも 7 時と読む） */
	isAsked?: boolean;
	/** 店の時計での今の分と、受付の刻み。«これから»«1 時間後» を次の枠へ寄せる */
	nowMinute: number;
	slotMinutes: number;
};

export function hearTime(text: SpeechText, options: HearTimeOptions): Heard<TimeWords, TimeWhy> {
	const { plain } = text;
	const nextSlot = (minute: number): TimeWords => {
		const slot = Math.ceil(minute / options.slotMinutes) * options.slotMinutes;
		return { hour: Math.floor(slot / 60), minute: slot % 60, part: null, about: "around" };
	};
	const later = SHIFT.test(plain) ? null : /(\d{1,3})(分|時間)(半)?後(?!ろ)/.exec(plain);
	if (later) {
		const added = Number(later[1]) * (later[2] === "分" ? 1 : 60) + (later[3] ? 30 : 0);
		const span = { start: later.index, end: later.index + later[0].length };
		return {
			kind: "value",
			value: nextSlot(options.nowMinute + added),
			isInferred: true,
			wasCorrected: false,
			spans: [span],
		};
	}
	const mentions = timeMentions(text);
	if (mentions.length === 0 && options.isAsked) {
		const bare = BARE_TIME.exec(plain);
		// «1930» のように数字だけで届くこともある
		const joined = /^、?([01]\d|2\d)([0-5]\d)(?!\d)/.exec(plain);
		const m = joined ?? bare;
		if (m) {
			const hour = Number(m[1]);
			const minute = joined ? Number(m[2]) : m[2] ? 30 : 0;
			mentions.push({
				value: { hour, minute, part: partOf(plain.slice(0, 4)), about: "exact" },
				start: m.index,
				end: m.index + m[0].length,
			});
		}
	}
	if (mentions.length === 0) {
		const now = /これから|今から|いまから|今すぐ|いますぐ/.exec(plain);
		if (!now) return { kind: "none" };
		return {
			kind: "value",
			value: nextSlot(options.nowMinute),
			isInferred: true,
			wasCorrected: false,
			spans: [{ start: now.index, end: now.index + now[0].length }],
		};
	}
	const { values, spans, wasCorrected } = settle(plain, mentions, isSameWords);
	if (values.length === 0) return { kind: "none" };
	if (values.length === 1) {
		return { kind: "value", value: values[0], isInferred: values[0].about !== "exact", wasCorrected, spans };
	}
	// «7 時から 9 時まで» は、来る時刻と帰る時刻
	const [from, to] = mentions;
	const between = plain.slice(from.end, to.start);
	if (values.length === 2 && /^(?:から|~|-)(?:、)?$/.test(between)) {
		if (to.value.about === "before" || /^まで/.test(plain.slice(to.end))) {
			return { kind: "value", value: from.value, isInferred: true, wasCorrected, spans };
		}
		return { kind: "ambiguous", options: values, why: "range", spans };
	}
	return { kind: "ambiguous", options: values, why: "several", spans };
}

/** «30 分後に» だけなら «これから 30 分後»。«30 分後にずらして» は今の予約からの差 */
const SHIFT =
	/(\d{1,3})(分|時間)(半)?(?:ほど|くらい|ぐらい|だけ)?(遅く|遅め|遅ら|おそく|おくら|後ろ|うしろ|後に(?=ずら|変|して|移)|早く|早め|はやく|はやめ|前倒し|前に)/;

/** «30 分遅く»«1 時間早めて»。変更のときだけ使う。ずらす分（早めるなら負） */
export function hearTimeShift(text: SpeechText): number | null {
	const m = SHIFT.exec(text.plain);
	if (!m) return null;
	const minutes = Number(m[1]) * (m[2] === "分" ? 1 : 60) + (m[3] ? 30 : 0);
	return /早|はや|前/.test(m[4]) ? -minutes : minutes;
}

/** その言い方が指しうる «分»。昼夜の言葉が無ければ、両方を候補にする */
export function minutesOf(words: TimeWords): number[] {
	const { hour, minute, part } = words;
	const at = (h: number) => h * 60 + minute;
	if (hour >= 13) return [at(hour)];
	const hours = ((): number[] => {
		switch (part) {
			case "morning":
				return [hour];
			case "am":
				return hour === 12 ? [0, 24] : hour <= 5 ? [hour, hour + 24] : [hour];
			case "noon":
				return hour <= 5 ? [hour + 12] : [hour];
			case "pm":
				return hour === 12 ? [12] : [hour + 12];
			case "evening":
				return [hour + 12];
			case "night":
				// «夜の 12 時»«夜の 1 時» は日付が変わった後。営業日は前日のまま
				return hour === 12 || hour === 0 ? [24] : hour <= 4 ? [hour + 24] : [hour + 12];
			case "late":
				return hour === 12 || hour === 0 ? [24] : hour <= 5 ? [hour + 24] : [hour + 12];
			case null:
				if (hour === 0) return [24];
				if (hour === 12) return [12, 24];
				return hour <= 5 ? [hour, hour + 12, hour + 24] : [hour, hour + 12];
		}
	})();
	return hours.map(at);
}

export type ResolvedTime =
	| { kind: "value"; minute: number; isInferred: boolean }
	/** day_or_night: 昼にも夜にも受けている / off_grid: 受付の刻みに無い / around: 幅のある言い方 */
	| { kind: "ambiguous"; options: number[]; why: "day_or_night" | "off_grid" | "around" }
	/** 受付時間の外。guess は «このつもりだろう» という時刻（最終入店の案内に使う） */
	| { kind: "outside"; guess: number };

/** その日の受付時間に当てて、何時のことかを決める */
export function resolveTime(words: TimeWords, periods: readonly ServicePeriod[], slotMinutes: number): ResolvedTime {
	const candidates = minutesOf(words);
	const starts = [...new Set(periods.flatMap((period) => startMinutesOf(period, slotMinutes)))].sort((a, b) => a - b);
	const isOpen = (minute: number) =>
		periods.some((period) => period.startMinute <= minute && minute <= period.lastEntryMinute);
	const open = candidates.filter(isOpen);
	if (open.length === 0) {
		// 夜だけの店への «10 時» は夜の 10 時。いちばん近い受付時間に寄る候補を、つもりとみなす
		const distance = (minute: number) =>
			Math.min(
				...periods.map((p) =>
					minute < p.startMinute ? p.startMinute - minute : Math.max(0, minute - p.lastEntryMinute),
				),
			);
		return { kind: "outside", guess: [...candidates].sort((a, b) => distance(a) - distance(b))[0] };
	}
	if (open.length > 1) return { kind: "ambiguous", options: open, why: "day_or_night" };
	const [minute] = open;
	if (words.about === "before" || words.about === "after") {
		const near =
			words.about === "after"
				? starts.filter((s) => s >= minute).slice(0, 2)
				: starts.filter((s) => s <= minute).slice(-2);
		if (near.length > 1) return { kind: "ambiguous", options: near, why: "around" };
	}
	if (starts.includes(minute))
		return { kind: "value", minute, isInferred: words.about !== "exact" || words.part === null };
	const before = starts.filter((s) => s < minute).pop();
	const after = starts.find((s) => s > minute);
	const near = [before, after].filter((s): s is number => s !== undefined && Math.abs(s - minute) <= 120);
	if (near.length === 1) return { kind: "ambiguous", options: near, why: "off_grid" };
	return near.length === 0 ? { kind: "outside", guess: minute } : { kind: "ambiguous", options: near, why: "off_grid" };
}
