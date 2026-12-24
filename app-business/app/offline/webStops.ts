import type { CalendarSaveInput, StoreCalendar } from "@shared/contracts/stores";
import { MAX_SLOTS_PER_DAY } from "@shared/domain/storeHours";
import { apiFetch, storePath } from "../lib/api";

/** ネット受付を停止する時間。両方 null なら 1 日中 */
export type StopWindow = { startMinute: number | null; endMinute: number | null };

/**
 * #2197 その日のネット受付を、時間と席種で停止する。
 *
 * 【設計】1 日・1 席種（null は全席）につき «停止する時間の一覧» を丸ごと送る。設定の «休業日と特別営業» と同じ行で、
 * 正はそちらの API（special-days）。台帳は読むだけなので、保存のあとは台帳を取り直す。
 */
export type WebStopsPort = {
	save: (date: string, seatTypeId: string | null, windows: readonly StopWindow[]) => Promise<void>;
};

export const httpWebStops = (storeId: string): WebStopsPort => ({
	save: async (date, seatTypeId, windows) => {
		const path = storePath(storeId, "/special-days");
		const { entries } = await apiFetch<StoreCalendar>(path, { query: { from: date, to: date } });
		const current = entries.filter(
			(entry) => entry.kind === "web_stop" && entry.serviceDate === date && entry.seatTypeId === seatTypeId,
		);
		if (windows.length === 0) {
			const ids = current.map((entry) => entry.id);
			if (ids.length > 0) await apiFetch<void>(`${path}/remove`, { method: "POST", body: { ids } });
			return;
		}
		const body: CalendarSaveInput = {
			dates: [date],
			kind: "web_stop",
			slots: windows.flatMap(({ startMinute, endMinute }) =>
				startMinute === null || endMinute === null ? [] : [{ startMinute, endMinute }],
			),
			seatTypeId,
			// 設定の画面で書いた理由を、ここからの変更で消さない
			note: current[0]?.note ?? null,
			publicNote: current[0]?.publicNote ?? null,
		};
		await apiFetch<unknown>(path, { method: "POST", body });
	},
});

/** 1 日・1 席種に登録できる時間帯の数 */
export const MAX_STOPS = MAX_SLOTS_PER_DAY;

/** 重なる時間・つながる時間は 1 つにする */
export function mergeWindows(windows: readonly StopWindow[]): StopWindow[] {
	if (windows.some((window) => window.startMinute === null || window.endMinute === null)) {
		return [{ startMinute: null, endMinute: null }];
	}
	const merged: { startMinute: number; endMinute: number }[] = [];
	for (const window of [...windows].sort((a, b) => a.startMinute! - b.startMinute!)) {
		const last = merged.at(-1);
		if (last && window.startMinute! <= last.endMinute) last.endMinute = Math.max(last.endMinute, window.endMinute!);
		else merged.push({ startMinute: window.startMinute!, endMinute: window.endMinute! });
	}
	return merged;
}
