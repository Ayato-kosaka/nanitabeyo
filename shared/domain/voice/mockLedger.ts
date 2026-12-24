/**
 * #2194 模擬の台帳（1 店ぶん）。画面の中だけで電話の受け答えを試すときと、台本のテストで使う。
 *
 * 【設計】
 * - 空きの判定は本物と同じ `availability.ts` を通す。模擬だけの «空いていることにする» 判定を持つと、
 *   試したときと本番で答えが変わる。模擬なのは «どこに保存するか» だけ。
 * - 通信の失敗（faults）を差し込める。«書けたのに返事が届かない» は手では起こせないので、ここで起こす。
 */
import {
	findSlots,
	judgeStart,
	type AvailabilityCourse,
	type AvailabilityDay,
	type AvailabilityQuery,
	type AvailabilityRules,
} from "../availability";
import { japaneseHolidayName } from "../holidays";
import { SeatingPlan, type SeatingTable } from "../seating";
import { addDays, toInstant, toServiceTime } from "../serviceDate";
import { pickAlternatives } from "./offers";
import type {
	BookingSnapshot,
	LedgerBooking,
	SlotOffer,
	SlotRefusal,
	VoiceLedger,
	VoiceMessage,
	VoiceSlot,
	VoiceStore,
	WriteAnswer,
} from "./types";

export type MockReservation = LedgerBooking & {
	status: "confirmed" | "requested" | "cancelled";
	tableIds: readonly string[];
	/** 電話で入ったもの以外（ほかの入口から先に入っていた予約）は null */
	idempotencyKey: string | null;
};
export type MockHold = {
	id: string;
	slot: VoiceSlot;
	expiresMs: number;
	tableIds: readonly string[];
	startMs: number;
	endMs: number;
};
export type MockWaitlistEntry = Parameters<VoiceLedger["addToWaitlist"]>[0];
export type MockChangeRequest = { reservationId: string; booking: BookingSnapshot };

/** その時間、その席の種類（null は全部）を使えなくする */
export type MockBlock = {
	serviceDate: string;
	fromMinute: number;
	toMinute: number;
	seatTypeId?: string | null;
	/** この卓だけは空けておく */
	exceptTableIds?: readonly string[];
};

/** request_lost: 届かず、書けていない / answer_lost: 書けたが、返事が届かない。1 回の書き込みで 1 つ使う */
export type MockFault = "request_lost" | "answer_lost";

export type MockLedgerInput = {
	store: VoiceStore;
	now: () => number;
	tables: readonly SeatingTable[];
	/** コースの決まり。無いコースは «いつでも・滞在は既定» */
	courseRules?: Readonly<Record<string, Partial<AvailabilityCourse>>>;
	bookings?: readonly LedgerBooking[];
	blocks?: readonly MockBlock[];
	holdMinutes?: number;
	leadMinutes?: number;
	durationMinutes?: number;
	/** 変更・取消の締切（来店の何分前まで） */
	changeDeadlineMinutes?: number;
	/** 転送したときに店の人が出るか */
	staffAnswers?: boolean;
	faults?: readonly MockFault[];
	/** 台帳にまったく届かない */
	isDown?: boolean;
};

export type MockLedger = VoiceLedger & {
	reservations: () => readonly MockReservation[];
	holds: () => readonly MockHold[];
	waitlist: () => readonly MockWaitlistEntry[];
	inbox: () => readonly VoiceMessage[];
	changeRequests: () => readonly MockChangeRequest[];
	/** 話している間に、ほかの客が同じ枠を取ろうとする。取れたら true */
	bookByOther: (slot: VoiceSlot) => boolean;
	setDown: (isDown: boolean) => void;
};

const COURSE_DEFAULT: AvailabilityCourse = {
	minParty: 1,
	maxParty: 99,
	durationMinutes: null,
	leadMinutes: 0,
	availableFrom: null,
	availableUntil: null,
	servicePeriodIds: [],
	seatTypeIds: [],
};

export function createMockLedger(input: MockLedgerInput): MockLedger {
	const { store, tables, now } = input;
	const holdMs = (input.holdMinutes ?? 5) * 60_000;
	const duration = input.durationMinutes ?? 120;
	const faults = [...(input.faults ?? [])];
	let isDown = input.isDown ?? false;
	let counter = 0;
	const reservations = new Map<string, MockReservation>();
	const holds = new Map<string, MockHold>();
	const answers = new Map<string, WriteAnswer>();
	const waitlist: MockWaitlistEntry[] = [];
	const inbox: VoiceMessage[] = [];
	const changeRequests: MockChangeRequest[] = [];

	const startOf = (slot: VoiceSlot) => toInstant(slot.serviceDate, slot.minute, store.timeZone).getTime();
	const lengthOf = (slot: VoiceSlot) =>
		((slot.courseId && input.courseRules?.[slot.courseId]?.durationMinutes) || duration) * 60_000;
	const isLive = (r: MockReservation) => r.status !== "cancelled";

	for (const booking of input.bookings ?? []) {
		const placed = place(booking, null, null);
		reservations.set(booking.id, {
			...booking,
			status: "confirmed",
			idempotencyKey: null,
			tableIds: placed.isAvailable ? placed.tableIds : [],
		});
	}

	function rules(): AvailabilityRules {
		return {
			timeZone: store.timeZone,
			slotMinutes: store.slotMinutes,
			defaultDurationMinutes: duration,
			turnoverMinutes: 0,
			webEnabled: true,
			webPausedUntilMs: null,
			webMinParty: 1,
			webMaxParty: store.maxParty,
			webLeadMinutes: input.leadMinutes ?? 60,
			webMaxDaysAhead: store.maxDaysAhead,
			arrivalMaxGroups: null,
			arrivalMaxCovers: null,
			holidayRule: store.holidayRule,
			periods: store.periods,
			durationRules: [],
		};
	}

	function dayOf(
		serviceDate: string,
		ignoreHoldId: string | null,
		ignoreReservationId: string | null,
	): AvailabilityDay {
		const items = [
			...[...reservations.values()].filter((r) => isLive(r) && r.id !== ignoreReservationId),
			...[...holds.values()]
				.filter((h) => h.expiresMs > now() && h.id !== ignoreHoldId)
				.map((h) => ({ ...h.slot, id: h.id, tableIds: h.tableIds })),
		];
		const blocks = (input.blocks ?? []).flatMap((block) =>
			tables
				.filter((t) => !block.seatTypeId || t.seatTypeId === block.seatTypeId)
				.filter((t) => !block.exceptTableIds?.includes(t.id))
				.map((t) => ({
					tableId: t.id,
					startMs: toInstant(block.serviceDate, block.fromMinute, store.timeZone).getTime(),
					endMs: toInstant(block.serviceDate, block.toMinute, store.timeZone).getTime(),
				})),
		);
		return {
			overrides: store.overrides[serviceDate] ?? [],
			arrivals: [],
			isHoliday: japaneseHolidayName(serviceDate) !== null,
			courseSoldCount: 0,
			plan: new SeatingPlan({
				tables,
				blocks,
				bookings: items.map((item) => ({
					id: item.id,
					partySize: item.partySize,
					startMs: startOf(item),
					endMs: startOf(item) + lengthOf(item),
					tableIds: item.tableIds,
					seatTypeId: item.seatTypeId,
					isFixed: false,
				})),
			}),
		};
	}

	function queryOf(slot: VoiceSlot): AvailabilityQuery {
		return {
			serviceDate: slot.serviceDate,
			partySize: slot.partySize,
			seatTypeId: slot.seatTypeId,
			channel: "ai",
			nowMs: now(),
			today: toServiceTime(new Date(now()), store.timeZone, store.dayEndHour).serviceDate,
			course: slot.courseId === null ? null : { ...COURSE_DEFAULT, ...input.courseRules?.[slot.courseId] },
		};
	}

	function place(slot: VoiceSlot, ignoreHoldId: string | null, ignoreReservationId: string | null) {
		return judgeStart(rules(), queryOf(slot), dayOf(slot.serviceDate, ignoreHoldId, ignoreReservationId), slot.minute);
	}

	function refusal(
		slot: VoiceSlot,
		reason: SlotRefusal["reason"],
		ignoreHoldId: string | null,
		ignoreReservationId: string | null,
	): SlotRefusal {
		const { today } = queryOf(slot);
		const seatTypeIds = slot.seatTypeId === null ? [null] : [slot.seatTypeId, ...store.seatTypes.map((s) => s.id)];
		const open: SlotOffer[] = [];
		for (const offset of [0, -1, 1, -2, 2, -3, 3]) {
			const serviceDate = addDays(slot.serviceDate, offset);
			if (serviceDate < today) continue;
			const day = dayOf(serviceDate, ignoreHoldId, ignoreReservationId);
			for (const seatTypeId of new Set(seatTypeIds)) {
				const { slots } = findSlots(rules(), queryOf({ ...slot, serviceDate, seatTypeId }), day);
				for (const found of slots) if (found.isAvailable) open.push({ serviceDate, minute: found.minute, seatTypeId });
			}
		}
		const asked = { serviceDate: slot.serviceDate, minute: slot.minute, seatTypeId: slot.seatTypeId };
		return { status: "unavailable", reason, alternatives: pickAlternatives(asked, open) };
	}

	const reach = () => {
		if (isDown) throw new Error("LEDGER_UNREACHABLE");
	};

	/** 書き込み。同じ鍵の 2 回目は、1 回目と同じ答えを返す */
	async function write(key: string, run: () => WriteAnswer): Promise<WriteAnswer> {
		reach();
		const known = answers.get(key);
		const fault = known ? undefined : faults.shift();
		if (fault === "request_lost") throw new Error("TIMEOUT");
		const answer = known ?? run();
		if (answer.status !== "refused") answers.set(key, answer);
		if (fault === "answer_lost") throw new Error("TIMEOUT");
		return answer;
	}

	const isPastDeadline = (r: MockReservation) => startOf(r) - now() < (input.changeDeadlineMinutes ?? 60) * 60_000;
	const nextId = (prefix: string) => `${prefix}-${++counter}`;

	return {
		reservations: () => [...reservations.values()],
		holds: () => [...holds.values()].filter((h) => h.expiresMs > now()),
		waitlist: () => waitlist,
		inbox: () => inbox,
		changeRequests: () => changeRequests,
		setDown: (value) => {
			isDown = value;
		},
		bookByOther(slot) {
			const placed = place(slot, null, null);
			if (!placed.isAvailable) return false;
			const id = nextId("other");
			reservations.set(id, {
				...slot,
				id,
				code: id,
				lockNo: 0,
				guestName: null,
				guestPhoneE164: "+810000000000",
				allergies: [],
				request: null,
				status: "confirmed",
				tableIds: placed.tableIds,
				idempotencyKey: null,
			});
			return true;
		},

		async checkAvailability({ slot, changingReservationId }) {
			reach();
			const placed = place(slot, null, changingReservationId);
			return placed.isAvailable ? { status: "available" } : refusal(slot, placed.reason!, null, changingReservationId);
		},
		async holdSlot({ slot, replacesHoldId, changingReservationId }) {
			reach();
			const placed = place(slot, replacesHoldId, changingReservationId);
			if (!placed.isAvailable) return refusal(slot, placed.reason!, replacesHoldId, changingReservationId);
			for (const move of placed.moves) {
				const moved = reservations.get(move.bookingId);
				if (moved) reservations.set(moved.id, { ...moved, tableIds: move.to });
				const held = holds.get(move.bookingId);
				if (held) holds.set(held.id, { ...held, tableIds: move.to });
			}
			if (replacesHoldId) holds.delete(replacesHoldId);
			const hold: MockHold = {
				id: nextId("hold"),
				slot: { ...slot },
				expiresMs: now() + holdMs,
				tableIds: placed.tableIds,
				startMs: placed.startMs,
				endMs: placed.endMs,
			};
			holds.set(hold.id, hold);
			return { status: "held", holdId: hold.id, expiresMs: hold.expiresMs };
		},
		async extendHold(holdId) {
			reach();
			const hold = holds.get(holdId);
			if (!hold || hold.expiresMs <= now()) return null;
			const extended = { ...hold, expiresMs: now() + holdMs };
			holds.set(holdId, extended);
			return { expiresMs: extended.expiresMs };
		},
		async releaseHold(holdId) {
			reach();
			holds.delete(holdId);
		},
		confirmBooking: ({ idempotencyKey, holdId, booking, mode }) =>
			write(idempotencyKey, () => {
				const hold = holds.get(holdId);
				if (!hold || hold.expiresMs <= now()) return { status: "refused", reason: "hold_expired" };
				const id = nextId("reservation");
				const code = String(1000 + counter);
				const status = mode === "request" ? "requested" : "confirmed";
				reservations.set(id, { ...booking, id, code, lockNo: 1, status, tableIds: hold.tableIds, idempotencyKey });
				holds.delete(holdId);
				return { status, reservationId: id, code, lockNo: 1 };
			}),
		async findBookings({ phoneE164, code }) {
			reach();
			return [...reservations.values()].filter(
				(r) =>
					isLive(r) &&
					startOf(r) > now() &&
					((phoneE164 !== null && r.guestPhoneE164 === phoneE164) ||
						(code !== null && r.code.toUpperCase() === code.toUpperCase())),
			);
		},
		changeBooking: ({ idempotencyKey, reservationId, lockNo, holdId, booking, mode }) =>
			write(idempotencyKey, () => {
				const found = reservations.get(reservationId);
				if (!found || !isLive(found)) return { status: "refused", reason: "not_found" };
				if (found.lockNo !== lockNo) return { status: "refused", reason: "already_changed" };
				if (isPastDeadline(found)) return { status: "refused", reason: "deadline_passed" };
				const hold = holds.get(holdId);
				if (!hold || hold.expiresMs <= now()) return { status: "refused", reason: "hold_expired" };
				holds.delete(holdId);
				if (mode === "request") {
					changeRequests.push({ reservationId, booking });
					return { status: "requested", reservationId, code: found.code, lockNo };
				}
				reservations.set(reservationId, {
					...found,
					...booking,
					lockNo: lockNo + 1,
					tableIds: hold.tableIds,
					idempotencyKey,
				});
				return { status: "confirmed", reservationId, code: found.code, lockNo: lockNo + 1 };
			}),
		cancelBooking: ({ callId, idempotencyKey, reservationId, lockNo }) =>
			write(idempotencyKey, () => {
				const found = reservations.get(reservationId);
				if (!found || !isLive(found)) return { status: "refused", reason: "not_found" };
				if (found.lockNo !== lockNo) return { status: "refused", reason: "already_changed" };
				if (isPastDeadline(found)) return { status: "refused", reason: "deadline_passed" };
				reservations.set(reservationId, { ...found, status: "cancelled", lockNo: lockNo + 1, idempotencyKey });
				// 発信者の番号は偽装できるので、取消は店の受付箱にも出す
				inbox.push({
					callId,
					idempotencyKey,
					kind: "other",
					body: "お電話でご予約が取り消されました。",
					isUrgent: false,
					phoneE164: found.guestPhoneE164,
					guestName: found.guestName,
					reservationId,
				});
				return { status: "confirmed", reservationId, code: found.code, lockNo: lockNo + 1 };
			}),
		async findByIdempotencyKey(key) {
			reach();
			return answers.get(key) ?? null;
		},
		async addToWaitlist(entry) {
			reach();
			waitlist.push(entry);
			return { ticketNo: waitlist.length };
		},
		async takeMessage(message) {
			reach();
			if (!inbox.some((m) => m.idempotencyKey === message.idempotencyKey)) inbox.push(message);
		},
		async transfer() {
			reach();
			return { status: input.staffAnswers ? "connected" : "no_answer" };
		},
	};
}
