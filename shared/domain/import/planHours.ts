/**
 * #2194 営業時間の取り込みの計画。行をまとめて «店ごとの 1 週間» にする。
 *
 * 【設計】店の営業時間は «週まるごと» で効く（行の無い曜日は定休。shared/utils/openingHours.ts）。
 * 一部の曜日だけのファイルをそのまま書くと、残りの曜日が全部 «定休» になる。
 * 書いていない曜日は missingDays で返すので、書く側はいまの営業時間を残すか、店に確かめること。
 */
import type { TimeSlot } from "./dateTime";
import type { HoursDay, ImportedHours } from "./hours";
import { isSameValue } from "./merge";
import type { ImportRow } from "./notes";
import { followLeads, splitUsable, summarizePlan, type PlanAction, type PlanSummary } from "./plan";
import type { TableCounts } from "./read";

/** 曜日（0 = 日曜、祝日は "holiday"）→ その日の営業 */
export type Week = Readonly<Partial<Record<HoursDay, DayHours>>>;
export type DayHours = { isClosed: boolean; slots: readonly TimeSlot[] };
export type StoreHours = {
	storeId: string;
	/** 書いてある曜日だけ */
	week: Week;
	exceptions: readonly (DayHours & { date: string })[];
	/** ファイルに書いていない曜日（祝日は数えない） */
	missingDays: readonly number[];
	/** 週の一部でも書いてあるのに missingDays がある。そのまま書くと残りが定休になる */
	isPartial: boolean;
};

export type HoursPlanInput = {
	counts: TableCounts;
	rows: readonly ImportRow<ImportedHours>[];
	/** いまの営業時間。変わらない行を «変わらない» と見せるため */
	existing?: Readonly<
		Record<string, { week: Week; exceptions: Readonly<Partial<Record<string, DayHours>>> } | undefined>
	>;
};
export type HoursPlan = {
	stores: readonly StoreHours[];
	actions: readonly PlanAction<ImportedHours>[];
	summary: PlanSummary;
};

const WEEK_DAYS: readonly number[] = [0, 1, 2, 3, 4, 5, 6];

export function planHoursImport(input: HoursPlanInput): HoursPlan {
	const { usable, skipped } = splitUsable(input.rows);
	const actions: PlanAction<ImportedHours>[] = [...skipped];
	/** 店ごとに、曜日（か日付）→ 時間と、それを最初に書いた行 */
	const stores = new Map<string, Map<string, { hours: DayHours; rowNo: number }>>();
	const leads: { rowNo: number; key: string; record: ImportedHours; storeId: string; ids: readonly string[] }[] = [];

	for (const { rowNo, key, record } of usable) {
		// 店の決まらない行は、読む所（hours.ts）で止めてある
		const storeId = record.storeId ?? "";
		const store = stores.get(storeId) ?? new Map<string, { hours: DayHours; rowNo: number }>();
		stores.set(storeId, store);
		const parts = record.exception
			? [{ id: record.exception.date, hours: pick(record.exception) }]
			: record.days.map((day) => ({ id: String(day.day), hours: pick(day) }));
		const others = parts.map(({ id }) => store.get(id));
		// 休みと営業が食い違う・時刻が重なる行は、先に書いてある行を取る
		const isConflict = parts.some(({ hours }, i) => {
			const other = others[i]?.hours;
			if (!other || isSameValue(other, hours)) return false;
			return other.isClosed || hours.isClosed || overlaps(other.slots, hours.slots);
		});
		if (isConflict) {
			actions.push({ type: "skip", rowNo, reason: "conflicts_with_row" });
			continue;
		}
		parts.forEach(({ id, hours }, i) => {
			const other = others[i];
			if (!other) store.set(id, { hours, rowNo });
			// 昼の行と夜の行が分かれている
			else if (!isSameValue(other.hours, hours)) {
				const slots = [...other.hours.slots, ...hours.slots].sort((a, b) => a.startMinute - b.startMinute);
				store.set(id, { rowNo: other.rowNo, hours: { isClosed: false, slots } });
			}
		});
		const first = others[0];
		if (first && others.every((other) => other !== undefined))
			actions.push({ type: "into_row", rowNo, key, intoRowNo: first.rowNo });
		else leads.push({ rowNo, key, record, storeId, ids: parts.map(({ id }) => id) });
	}

	// 昼と夜の行をまとめ終わってから、いまの営業時間と比べる
	for (const { rowNo, key, record, storeId, ids } of leads) {
		const now = input.existing?.[storeId];
		const pairs = ids.map((id) => ({
			next: stores.get(storeId)?.get(id)?.hours,
			current: (now?.week as Readonly<Record<string, DayHours | undefined>> | undefined)?.[id] ?? now?.exceptions[id],
		}));
		const row = { rowNo, key, record };
		if (pairs.every(({ current }) => current === undefined)) actions.push({ type: "create", ...row, mergedRowNos: [] });
		else if (pairs.every(({ current, next }) => isSameValue(current, next)))
			actions.push({ type: "unchanged", ...row, targetId: storeId, kept: [] });
		else actions.push({ type: "update", ...row, targetId: storeId, patch: {}, before: {}, kept: [] });
	}

	const settled = followLeads(actions);
	return {
		stores: [...stores].map(([storeId, store]): StoreHours => {
			const isDate = (id: string) => id.includes("-");
			const entries = [...store].map(([id, { hours }]) => [id, hours] as const);
			const week = entries.filter(([id]) => !isDate(id));
			const missingDays = WEEK_DAYS.filter((day) => !store.has(String(day)));
			return {
				storeId,
				week: Object.fromEntries(week),
				exceptions: entries
					.filter(([id]) => isDate(id))
					.map(([date, hours]) => ({ date, ...hours }))
					.sort((a, b) => (a.date < b.date ? -1 : 1)),
				missingDays,
				isPartial: week.length > 0 && missingDays.length > 0,
			};
		}),
		actions: settled,
		summary: summarizePlan(settled, input.counts),
	};
}

const pick = ({ isClosed, slots }: DayHours): DayHours => ({ isClosed, slots });
const overlaps = (a: readonly TimeSlot[], b: readonly TimeSlot[]) =>
	a.some((x) => b.some((y) => x.startMinute < y.endMinute && y.startMinute < x.endMinute));
