import {
	MEMO_KEYS,
	type BookingMemo,
	type MemoKey,
	type MemoRead,
	type MemoStore,
	type MemoWhy,
} from "@shared/domain/bookingMemo";
import type { LedgerState } from "@shared/domain/ledger/types";
import { formatPhone, toE164 } from "../../../lib/phone";
import type { GuestMatch } from "../../../offline";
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

/** 予約の入力欄と日付。日付だけは入力欄の外（useNewBooking の setDate）が持つ */
export type Entry = BookingDraft & { date: string };

/** メモの項目と、入力欄の対応 */
const FIELDS: Readonly<Record<MemoKey, readonly (keyof Entry)[]>> = {
	purpose: [],
	date: ["date"],
	minute: ["minute"],
	party: ["partySize", "childCount"],
	name: ["name"],
	phone: ["phone"],
	course: ["courses"],
	seatTypeId: ["seatTypeId"],
	allergies: ["allergies"],
	request: ["guestRequest"],
};
export const fieldsOf = (entry: Entry, key: MemoKey): Partial<Entry> =>
	Object.fromEntries(FIELDS[key].map((field) => [field, entry[field]]));

/** 担当者が入力欄を変更した項目 */
export const keysIn = (patch: Partial<Entry>): MemoKey[] =>
	MEMO_KEYS.filter((key) => FIELDS[key].some((field) => field in patch));

/** 1 つの項目を、予約の入力欄の値にする */
export function patchOf(item: Item, entry: Pick<Entry, "partySize" | "allergies">): Partial<Entry> {
	switch (item.key) {
		case "purpose":
			return {};
		case "date":
			return { date: item.value };
		case "minute":
			return { minute: item.value };
		case "party":
			return { partySize: item.value.partySize, childCount: item.value.childCount };
		case "name":
			return { name: item.value };
		case "phone":
			return { phone: phoneText(item.value) };
		case "course":
			return { courses: item.value === null ? [] : [{ courseId: item.value, quantity: entry.partySize }] };
		case "seatTypeId":
			return { seatTypeId: item.value, tableId: null };
		case "allergies":
			// 顧客台帳に登録されているアレルギーは消さない
			return { allergies: [...new Set([...entry.allergies, ...item.value])] };
		case "request":
			return { guestRequest: item.value };
	}
}
export const phoneText = (value: string): string => (value.startsWith("+") ? formatPhone(value) : value);

/** 前に読み取った値と同じ項目。読み直しても、担当者の修正を上書きしない */
export const isSameRead = (before: BookingMemo | null, after: BookingMemo, key: MemoKey): boolean =>
	before !== null && JSON.stringify(before[key]) === JSON.stringify(after[key]);

/** 申し送りへ、当てはまらなかった文を加える。前の読み取りで加えた文は入れ替える */
export const noteWith = (note: string, before: readonly string[], after: readonly string[]): string =>
	[...note.split("\n").filter((line) => line !== "" && !before.includes(line)), ...after].join("\n");

// ---- 担当者に示す内容 ----

export type ReviewWhy =
	| MemoWhy
	/** 選択中のお客様の登録内容と、メモの記載が異なる */
	| "guest_differs"
	/** 選択を解除したお客様の登録内容が、入力欄に残っている */
	| "guest_released"
	/** メモには «アレルギーなし» とあるが、入力欄にアレルギーがある */
	| "allergy_registered";
export type ReviewRead<T> = MemoRead<T> | { state: "check"; value: T; options: readonly T[]; why: ReviewWhy };
export type Review = { [K in MemoKey]: ReviewRead<MemoValue<K>> } & Pick<BookingMemo, "rest">;

/**
 * 読み取った内容と、入力欄・顧客台帳の内容を突き合わせる。表示する値と登録する値を、必ず一致させる。
 */
export function reviewOf(
	memo: BookingMemo,
	{ entry, guest, released }: { entry: Entry | null; guest: GuestMatch | null; released: GuestMatch | null },
): Review {
	const review: Review = { ...memo };
	const ask = <T>(value: T, options: readonly T[], why: ReviewWhy): ReviewRead<T> => ({
		state: "check",
		value,
		options,
		why,
	});
	if (!entry) return review;
	if (guest?.name && memo.name.state !== "missing") {
		const written = memo.name.state === "check" ? memo.name.options : [memo.name.value];
		review.name = written.some((name) => isSameName(name, entry.name))
			? { state: "sure", value: entry.name }
			: ask(entry.name, [entry.name, ...written], "guest_differs");
	}
	if (guest?.phoneE164 && memo.phone.state !== "missing") {
		const written = memo.phone.state === "check" ? memo.phone.options : [memo.phone.value];
		const phone = toE164(entry.phone) ?? entry.phone;
		review.phone = written.includes(phone)
			? { state: "sure", value: phone }
			: ask(phone, [phone, ...written], "guest_differs");
	}
	const written = memo.allergies.state === "missing" ? [] : memo.allergies.value;
	if (released?.allergies.some((name) => entry.allergies.includes(name) && !written.includes(name))) {
		const others = entry.allergies.filter((name) => !released.allergies.includes(name) || written.includes(name));
		review.allergies = ask(entry.allergies, [entry.allergies, others], "guest_released");
	} else if (memo.allergies.state !== "missing" && written.length === 0 && entry.allergies.length > 0) {
		review.allergies = ask(entry.allergies, [entry.allergies], "allergy_registered");
	}
	if (released?.phoneE164 && memo.phone.state === "missing" && toE164(entry.phone) === released.phoneE164) {
		review.phone = ask(released.phoneE164, [released.phoneE164, ""], "guest_released");
	}
	return review;
}

/** «鈴木» と «鈴木 一郎» は、同じお客様とみなす */
export function isSameName(a: string, b: string): boolean {
	const [x, y] = [a, b].map((name) => name.normalize("NFKC").replace(/\s/g, ""));
	return x.startsWith(y) || y.startsWith(x);
}

/** 読み取れなければ、担当者が入力欄を確認するまで登録させない項目。初期値のまま登録されるのを防ぐ */
const NEEDED: readonly MemoKey[] = ["date", "minute", "party"];

/** 登録済みの席・コースとしては読み取れず、要望か申し送りに入る記載。«窓側希望»«個室不可»«コース未定» */
const WRITTEN: Partial<Record<MemoKey, RegExp>> = {
	course: /コース|プラン/,
	seatTypeId: /席|窓側|窓際|個室|座敷|カウンター|テーブル|テラス|ソファ|喫煙|禁煙/,
};

export type MemoGroups = {
	/** 確認が済むまで登録できない */
	pending: readonly MemoKey[];
	read: readonly MemoKey[];
	/** メモに記載がない。または、記載はあるが使用できない（理由を示す） */
	missing: readonly MemoKey[];
};
export function groupsOf(review: Review, confirmed: ReadonlySet<MemoKey>): MemoGroups {
	const isPending = (key: MemoKey) =>
		!confirmed.has(key) && (review[key].state === "check" || (review[key].state === "missing" && NEEDED.includes(key)));
	// 用件（変更・キャンセル）は、入力欄の項目ではない
	const fields = MEMO_KEYS.filter((key) => key !== "purpose");
	const texts = [review.request.state === "missing" ? "" : review.request.value, ...review.rest];
	const isWritten = (key: MemoKey) => texts.some((text) => WRITTEN[key]?.test(text));
	const isAbsent = (key: MemoKey) => {
		const item = review[key];
		return item.state === "missing" && (item.why !== null || !isWritten(key));
	};
	return {
		pending: MEMO_KEYS.filter(isPending),
		read: fields.filter((key) => review[key].state !== "missing" && !isPending(key)),
		missing: fields.filter((key) => isAbsent(key) && !isPending(key) && !confirmed.has(key)),
	};
}
