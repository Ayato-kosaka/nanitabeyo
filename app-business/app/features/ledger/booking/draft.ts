import type { CourseOrder, ReservationChanges, ReservationCreate } from "@shared/domain/ledger/commands";
import { minuteOf } from "@shared/domain/ledger/select";
import type { LedgerState, Reservation } from "@shared/domain/ledger/types";
import { toInstant } from "@shared/domain/serviceDate";
import { formatPhone, toE164 } from "../../../lib/phone";
import type { GuestMatch } from "../../../offline";

/** 予約の入力欄の中身。新しく入れるときも、直すときも同じ形 */
export type BookingDraft = {
	partySize: number;
	childCount: number;
	minute: number;
	/** null は «おまかせ»（コースと人数の決まりに任せる） */
	durationMinutes: number | null;
	/** 店の人が選んだ卓。null は «おまかせ» */
	tableId: string | null;
	seatTypeId: string | null;
	courses: readonly CourseOrder[];
	guestId: string | null;
	name: string;
	phone: string;
	allergies: readonly string[];
	guestRequest: string;
	occasion: string;
	staffNote: string;
	tags: readonly string[];
};

export const emptyDraft = (seat: Pick<BookingDraft, "partySize" | "minute" | "tableId">): BookingDraft => ({
	...seat,
	childCount: 0,
	durationMinutes: null,
	seatTypeId: null,
	courses: [],
	guestId: null,
	name: "",
	phone: "",
	allergies: [],
	guestRequest: "",
	occasion: "",
	staffNote: "",
	tags: [],
});

/** 顧客台帳のお客様を入力欄に反映する。すでに入力したアレルギーとタグは残す */
export function guestPatch(current: Partial<BookingDraft>, guest: GuestMatch): Partial<BookingDraft> {
	return {
		guestId: guest.id,
		name: guest.name || (current.name ?? ""),
		phone: guest.phoneE164 ? formatPhone(guest.phoneE164) : (current.phone ?? ""),
		allergies: [...new Set([...(current.allergies ?? []), ...guest.allergies])],
		tags: [...new Set([...(current.tags ?? []), ...guest.tags])],
	};
}

const textOrNull = (value: string) => value.trim() || null;

export const startMsOf = (state: LedgerState, minute: number) =>
	toInstant(state.serviceDate, minute, state.timeZone).getTime();

export function createCommandOf(
	state: LedgerState,
	draft: BookingDraft,
	tableIds: readonly string[] | null,
	ids: { id: string; code: string },
): ReservationCreate {
	return {
		type: "reservation.create",
		...ids,
		source: "phone",
		startMs: startMsOf(state, draft.minute),
		partySize: draft.partySize,
		childCount: draft.childCount,
		durationMinutes: draft.durationMinutes,
		seatTypeId: draft.seatTypeId,
		courses: draft.courses,
		tableIds,
		details: {
			guestId: draft.guestId,
			guestName: textOrNull(draft.name),
			guestPhoneE164: toE164(draft.phone),
			allergies: draft.allergies,
			guestRequest: textOrNull(draft.guestRequest),
			occasion: textOrNull(draft.occasion),
			staffNote: textOrNull(draft.staffNote),
			tags: draft.tags,
		},
	};
}

/** 登録できなかった予約の内容を、入力欄に戻す。時刻は営業日が決まってから入れるので、含まない */
export function patchOf(command: ReservationCreate): Partial<BookingDraft> {
	const { details = {} } = command;
	return {
		partySize: command.partySize,
		childCount: command.childCount ?? 0,
		durationMinutes: command.durationMinutes ?? null,
		seatTypeId: command.seatTypeId ?? null,
		tableId: command.tableIds?.[0] ?? null,
		courses: command.courses ?? [],
		guestId: details.guestId ?? null,
		name: details.guestName ?? "",
		phone: details.guestPhoneE164 ? formatPhone(details.guestPhoneE164) : "",
		allergies: details.allergies ?? [],
		guestRequest: details.guestRequest ?? "",
		occasion: details.occasion ?? "",
		staffNote: details.staffNote ?? "",
		tags: details.tags ?? [],
	};
}

/** いま入っている予約を、入力欄の形にする */
export function draftOf(state: LedgerState, row: Reservation, phone: string): BookingDraft {
	return {
		partySize: row.partySize,
		childCount: row.childCount,
		minute: minuteOf(state, row.startMs),
		durationMinutes: Math.round((row.endMs - row.startMs) / 60_000),
		tableId: null,
		seatTypeId: row.seatTypeId,
		courses: (state.courseLines[row.id] ?? []).flatMap((line) =>
			line.courseId ? [{ courseId: line.courseId, quantity: line.quantity, note: line.note }] : [],
		),
		guestId: row.guestId,
		name: row.guestName ?? "",
		phone,
		allergies: row.allergies,
		guestRequest: row.guestRequest ?? "",
		occasion: row.occasion ?? "",
		staffNote: row.staffNote ?? "",
		tags: row.tags,
	};
}

const isSame = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * 直した項目だけを取り出す。直していない項目まで送ると、開いている間にほかの人が直した所を
 * 古い値で上書きしてしまう。values には «直す前の値» を入れ、ぶつかったかどうかを台帳の規則が見る。
 */
export function changesOf(
	before: BookingDraft & { startMs: number },
	after: BookingDraft & { startMs: number },
): { changes: ReservationChanges; values: ReservationChanges } {
	const changes: Record<string, unknown> = {};
	const values: Record<string, unknown> = {};
	const put = (key: keyof ReservationChanges, from: unknown, to: unknown) => {
		if (isSame(from, to)) return;
		changes[key] = to;
		values[key] = from;
	};
	put("startMs", before.startMs, after.startMs);
	put("partySize", before.partySize, after.partySize);
	put("childCount", before.childCount, after.childCount);
	put("durationMinutes", before.durationMinutes, after.durationMinutes);
	put("seatTypeId", before.seatTypeId, after.seatTypeId);
	put("courses", before.courses, after.courses);
	put("guestId", before.guestId, after.guestId);
	put("guestName", textOrNull(before.name), textOrNull(after.name));
	put("guestPhoneE164", toE164(before.phone), toE164(after.phone));
	put("allergies", before.allergies, after.allergies);
	put("guestRequest", textOrNull(before.guestRequest), textOrNull(after.guestRequest));
	put("occasion", textOrNull(before.occasion), textOrNull(after.occasion));
	put("staffNote", textOrNull(before.staffNote), textOrNull(after.staffNote));
	put("tags", before.tags, after.tags);
	return { changes: changes as ReservationChanges, values: values as ReservationChanges };
}
