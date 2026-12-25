import { MEMO_KEYS, type BookingMemo, type MemoKey, type MemoRead, type MemoStore } from "@shared/domain/bookingMemo";
import type { LedgerState } from "@shared/domain/ledger/types";
import { formatPhone } from "../../../lib/phone";
import type { BookingDraft } from "../booking/draft";

/** 読み取りに要る店舗の設定を、表示している日の台帳から作る（通信しない） */
export const memoStoreOf = (state: LedgerState): MemoStore => ({
	timeZone: state.timeZone,
	dayEndHour: state.settings.dayEndHour,
	slotMinutes: state.settings.slotMinutes,
	holidayRule: state.settings.holidayRule,
	periods: state.periods,
	overrides: { [state.serviceDate]: state.overrides },
	seatTypes: state.seatTypes,
	courses: Object.values(state.courses)
		.filter(({ isActive }) => isActive)
		.sort((a, b) => a.sortOrder - b.sortOrder),
});

export type MemoValue<K extends MemoKey> = BookingMemo[K] extends MemoRead<infer T> ? T : never;
type Item = { [K in MemoKey]: { key: K; value: MemoValue<K> } }[MemoKey];

/** 1 つの項目を、予約の入力欄の値にする。日付だけは入力欄の外（useNewBooking の setDate）が持つ */
export function patchOf(item: Item, draft: Pick<BookingDraft, "partySize" | "allergies">): Partial<BookingDraft> {
	switch (item.key) {
		case "date":
			return {};
		case "minute":
			return { minute: item.value };
		case "party":
			return { partySize: item.value.partySize, childCount: item.value.childCount };
		case "name":
			return { name: item.value };
		case "phone":
			return { phone: item.value.startsWith("+") ? formatPhone(item.value) : item.value };
		case "course":
			return { courses: item.value === null ? [] : [{ courseId: item.value, quantity: draft.partySize }] };
		case "seatTypeId":
			return { seatTypeId: item.value, tableId: null };
		case "allergies":
			// 顧客台帳に登録されているアレルギーは消さない
			return { allergies: [...new Set([...draft.allergies, ...item.value])] };
		case "request":
			return { guestRequest: item.value };
	}
}

/** 担当者が入力欄を変更した項目 */
export function keysIn(patch: Partial<BookingDraft>): MemoKey[] {
	const keys: Partial<Record<keyof BookingDraft, MemoKey>> = {
		minute: "minute",
		partySize: "party",
		childCount: "party",
		name: "name",
		phone: "phone",
		courses: "course",
		seatTypeId: "seatTypeId",
		allergies: "allergies",
		guestRequest: "request",
	};
	return Object.keys(patch).flatMap((name) => keys[name as keyof BookingDraft] ?? []);
}

/** 読み取れなければ、担当者が入力欄を確認するまで登録させない項目。初期値のまま登録されるのを防ぐ */
const NEEDED: readonly MemoKey[] = ["date", "minute", "party"];

export type MemoGroups = {
	/** 確認が済むまで登録できない */
	pending: readonly MemoKey[];
	read: readonly MemoKey[];
	missing: readonly MemoKey[];
};
export function groupsOf(memo: BookingMemo, confirmed: ReadonlySet<MemoKey>): MemoGroups {
	const isPending = (key: MemoKey) =>
		!confirmed.has(key) && (memo[key].state === "check" || (memo[key].state === "missing" && NEEDED.includes(key)));
	return {
		pending: MEMO_KEYS.filter(isPending),
		read: MEMO_KEYS.filter((key) => memo[key].state !== "missing" && !isPending(key)),
		missing: MEMO_KEYS.filter((key) => memo[key].state === "missing" && !isPending(key) && !confirmed.has(key)),
	};
}

/** 前に読み取った値と同じ項目。読み直しても、担当者の修正を上書きしない */
export const isSameRead = (before: BookingMemo | null, after: BookingMemo, key: MemoKey): boolean =>
	before !== null && JSON.stringify(before[key]) === JSON.stringify(after[key]);

/** 申し送りへ、当てはまらなかった文を加える。前の読み取りで加えた文は入れ替える */
export const noteWith = (note: string, before: readonly string[], after: readonly string[]): string =>
	[...note.split("\n").filter((line) => line !== "" && !before.includes(line)), ...after].join("\n");
