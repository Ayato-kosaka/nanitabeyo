/**
 * #2194 営業日と «分» の計算。
 *
 * 【設計】深夜営業の店では 25:30 の予約が «前日の営業» に入る。予約は UTC の時刻で保存し、
 * 一覧・締め・集計は営業日（service_date）で引く。両者の変換を各所で書くと必ずずれるので、
 * API・画面・取り込みはすべてここを通す。
 */

const formatters = new Map<string, Intl.DateTimeFormat>();
function formatter(timeZone: string): Intl.DateTimeFormat {
	let found = formatters.get(timeZone);
	if (!found) {
		found = new Intl.DateTimeFormat("en-CA", {
			timeZone,
			hourCycle: "h23",
			year: "numeric",
			month: "2-digit",
			day: "2-digit",
			hour: "2-digit",
			minute: "2-digit",
			second: "2-digit",
		});
		formatters.set(timeZone, found);
	}
	return found;
}

type LocalParts = { year: number; month: number; day: number; hour: number; minute: number; second: number };

function localParts(instant: Date, timeZone: string): LocalParts {
	const parts: Record<string, number> = {};
	for (const part of formatter(timeZone).formatToParts(instant)) {
		if (part.type !== "literal") parts[part.type] = Number(part.value);
	}
	return parts as unknown as LocalParts;
}

/** その瞬間の、現地と UTC の差（分） */
function offsetMinutes(instant: Date, timeZone: string): number {
	const p = localParts(instant, timeZone);
	const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
	return Math.round((asUtc - Math.floor(instant.getTime() / 1000) * 1000) / 60000);
}

const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

export function addDays(date: string, days: number): string {
	const m = DATE_PATTERN.exec(date);
	if (!m) throw new Error("INVALID_DATE");
	return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + days)).toISOString().slice(0, 10);
}

/** 暦にある日付か。形だけが合う値（2026-13-45 など）は、計算の途中で別の日付に変わるため受け付けない */
export const isServiceDate = (value: string | null | undefined): value is string =>
	!!value && DATE_PATTERN.test(value) && addDays(value, 0) === value;

/** 0 = 日曜 … 6 = 土曜 */
export function dayOfWeek(date: string): number {
	const m = DATE_PATTERN.exec(date);
	if (!m) throw new Error("INVALID_DATE");
	return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))).getUTCDay();
}

/**
 * 営業日 + «0:00 からの分»（25:30 = 1530）→ 実際の時刻。
 */
export function toInstant(serviceDate: string, minute: number, timeZone: string): Date {
	const m = DATE_PATTERN.exec(serviceDate);
	if (!m) throw new Error("INVALID_DATE");
	const wallAsUtc = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) + minute * 60000;
	// 夏時間のある地域では、差を «引いた後の瞬間» でもう一度確かめる
	const first = wallAsUtc - offsetMinutes(new Date(wallAsUtc), timeZone) * 60000;
	return new Date(wallAsUtc - offsetMinutes(new Date(first), timeZone) * 60000);
}

/**
 * 実際の時刻 → 営業日と分。`dayEndHour` = 29 なら、翌 5:00 より前は前日の営業。
 */
export function toServiceTime(
	instant: Date,
	timeZone: string,
	dayEndHour: number,
): { serviceDate: string; minute: number } {
	const p = localParts(instant, timeZone);
	const pad = (n: number) => String(n).padStart(2, "0");
	const calendarDate = `${p.year}-${pad(p.month)}-${pad(p.day)}`;
	const minute = p.hour * 60 + p.minute;
	const boundary = (dayEndHour - 24) * 60;
	if (minute < boundary) return { serviceDate: addDays(calendarDate, -1), minute: minute + 1440 };
	return { serviceDate: calendarDate, minute };
}

/** 1530 → "25:30" */
export function formatMinute(minute: number): string {
	return `${Math.floor(minute / 60)}:${String(minute % 60).padStart(2, "0")}`;
}
