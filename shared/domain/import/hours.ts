/**
 * #2194 営業時間の表を読む（多店舗のとき。1 行 1 店 1 曜日、または 1 行 1 店で曜日が横に並ぶ形）。
 */
import type { ColumnMap } from "./columns";
import { convertRows, type RowEdits, type RowReader } from "./convert";
import { parseDate, parseDays, parseTime, parseTimeRanges, type TimeRangesResult, type TimeSlot } from "./dateTime";
import { columnDateOrder } from "./guests";
import type { ImportRow } from "./notes";
import type { ImportTable } from "./read";
import { collapseSpaces, foldWidth, nameKey } from "./text";
import { parseFlag } from "./amounts";

export type ImportedHours = {
	/** 店の名前。1 店だけのファイルでは null */
	storeName: string | null;
	storeId: string | null;
	/** 0 = 日曜 … 6 = 土曜、"holiday" = 祝日。日付で書いた行では空 */
	days: readonly { day: HoursDay; isClosed: boolean; slots: readonly TimeSlot[] }[];
	/** 特別営業・臨時休業の日 */
	exception: { date: string; isClosed: boolean; slots: readonly TimeSlot[] } | null;
	lastOrderMinute: number | null;
};
export type HoursDay = 0 | 1 | 2 | 3 | 4 | 5 | 6 | "holiday";

export type HoursConvertOptions = {
	today: string;
	/** 店の名前から id を引く。名前は正式名・社内の呼び名のどちらでもよい */
	stores: readonly { id: string; names: readonly string[] }[];
	/** 店の列が無いとき・1 店だけの会社のとき */
	defaultStoreId?: string | null;
	edits?: RowEdits;
};

const WEEK: readonly HoursDay[] = [0, 1, 2, 3, 4, 5, 6];

export function convertHours(
	table: ImportTable,
	map: ColumnMap,
	options: HoursConvertOptions,
): readonly ImportRow<ImportedHours>[] {
	const storeByName = new Map(
		options.stores.flatMap(({ id, names }) => names.map((name) => [nameKey(name), id] as const)),
	);
	const order = columnDateOrder(table, map, "date");
	const isWide = map.columns.some(({ field }) => field?.startsWith("day_"));
	let lastStore: string | null = null;

	return convertRows<ImportedHours>(table, map, options.edits, (reader) => {
		const rawStore = collapseSpaces(foldWidth(reader.get("store")));
		// 店の名前のセルが結合されていると、2 行目から空になる
		if (rawStore) lastStore = rawStore;
		const storeName: string | null = lastStore;
		const storeId =
			storeName === null ? (options.defaultStoreId ?? null) : (storeByName.get(nameKey(storeName)) ?? null);
		if (storeId === null) reader.note("blocked", "store", "store_unknown", storeName ?? "");

		if (isWide) {
			const days = readWide(reader);
			if (days.length === 0) reader.note("blocked", "range", "required_missing", "");
			return {
				key: `${storeId}|week`,
				record: { storeName, storeId, days, exception: null, lastOrderMinute: null },
			};
		}

		const hours = readHours(reader);
		const rawDate = reader.get("date");
		if (rawDate) {
			const parsed = parseDate(rawDate, { purpose: "future", today: options.today, order });
			for (const fix of parsed.fixes) reader.note("fixed", "date", fix, rawDate, parsed.date);
			for (const guess of parsed.guesses) reader.note("check", "date", guess, rawDate, parsed.date);
			if (parsed.date === null) reader.note("blocked", "date", parsed.issue ?? "date_invalid", rawDate);
			return {
				key: `${storeId}|${parsed.date}`,
				record:
					parsed.date === null
						? null
						: {
								storeName,
								storeId,
								days: [],
								exception: { date: parsed.date, isClosed: hours.isClosed, slots: hours.slots },
								lastOrderMinute: hours.lastOrderMinute,
							},
			};
		}
		const rawDay = reader.get("day");
		const parsed = parseDays(rawDay);
		if (parsed.issue) reader.note("blocked", "day", parsed.issue, rawDay);
		else if (parsed.days.length === 0 && !parsed.includesHoliday)
			reader.note("blocked", "day", "required_missing", rawDay);
		const targets: HoursDay[] = [...WEEK.filter((day) => parsed.days.includes(day as number))];
		if (parsed.includesHoliday) targets.push("holiday");
		return {
			key: `${storeId}|${targets.join(",")}|${hours.slots[0]?.startMinute ?? "closed"}`,
			record: {
				storeName,
				storeId,
				days: targets.map((day) => ({ day, isClosed: hours.isClosed, slots: hours.slots })),
				exception: null,
				lastOrderMinute: hours.lastOrderMinute,
			},
		};
	});
}

function readWide(reader: RowReader): ImportedHours["days"] {
	const days: { day: HoursDay; isClosed: boolean; slots: readonly TimeSlot[] }[] = [];
	for (const day of [...WEEK, "holiday" as const]) {
		const field = `day_${day}`;
		const raw = reader.get(field);
		if (raw === "") continue;
		const parsed = checkRanges(reader, field, raw);
		if (parsed.issue === null) days.push({ day, isClosed: parsed.isClosed, slots: parsed.slots });
	}
	return days;
}

function checkRanges(reader: RowReader, field: string, raw: string): TimeRangesResult {
	const parsed = parseTimeRanges(raw);
	if (parsed.issue) reader.note("blocked", field, parsed.issue, raw);
	return parsed;
}

/** «営業時間» の 1 欄でも、開店・閉店の 2 欄でも、昼と夜の 4 欄でも読む */
function readHours(reader: RowReader): {
	isClosed: boolean;
	slots: readonly TimeSlot[];
	lastOrderMinute: number | null;
} {
	const rawClosed = reader.get("is_closed");
	const closedFlag = parseFlag(rawClosed).value ?? /休/.test(rawClosed);
	const slots: TimeSlot[] = [];
	let lastOrderMinute: number | null = null;
	let isClosed = closedFlag;
	for (const field of ["range", "range2"]) {
		const raw = reader.get(field);
		if (raw === "") continue;
		const parsed = checkRanges(reader, field, raw);
		slots.push(...parsed.slots);
		// 昼だけ «-» で夜は営業、という書き方がある
		if (parsed.isClosed && field === "range" && !reader.get("range2")) isClosed = true;
		lastOrderMinute = parsed.lastOrderMinute ?? lastOrderMinute;
	}
	for (const [open, close] of [
		["open", "close"],
		["open2", "close2"],
	]) {
		const [rawOpen, rawClose] = [reader.get(open), reader.get(close)];
		if (rawOpen === "" && rawClose === "") continue;
		if (/休|closed/i.test(rawOpen)) {
			isClosed = true;
			continue;
		}
		const start = parseTime(rawOpen).minute;
		const end = parseTime(rawClose).minute;
		if (start === null || end === null) {
			reader.note("blocked", open, "hours_invalid", `${rawOpen} - ${rawClose}`);
			continue;
		}
		slots.push({ startMinute: start, endMinute: end <= start ? end + 1440 : end });
	}
	const rawLastOrder = reader.get("last_order");
	if (rawLastOrder) lastOrderMinute = parseTime(rawLastOrder).minute ?? lastOrderMinute;
	slots.sort((a, b) => a.startMinute - b.startMinute);
	if (slots.some((slot, i) => i > 0 && slot.startMinute < slots[i - 1].endMinute))
		reader.note("check", "range", "hours_overlap", slots.map(slotText).join(" / "));
	// 休みの印と時刻の両方がある。休みと言っている方を取り、確かめてもらう
	if (isClosed && slots.length > 0) reader.note("check", "is_closed", "hours_invalid", slots.map(slotText).join(" / "));
	if (!isClosed && slots.length === 0) reader.note("blocked", "range", "required_missing", "");
	return { isClosed, slots: isClosed ? [] : slots, lastOrderMinute };
}

const slotText = ({ startMinute, endMinute }: TimeSlot) =>
	[startMinute, endMinute].map((m) => `${Math.floor(m / 60)}:${String(m % 60).padStart(2, "0")}`).join("-");
