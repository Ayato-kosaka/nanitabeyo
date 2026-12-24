import type { DurationRule, ServicePeriod } from "../../availability";
import { toInstant } from "../../serviceDate";
import type { LedgerCommand } from "../commands";
import { decide, type Accepted, type LedgerContext } from "../decide";
import { applyPatch, buildLedgerState } from "../patch";
import type { LedgerReasonCode } from "../reasons";
import type { LedgerSettings, LedgerState, LedgerTable } from "../types";
import assert from "node:assert/strict";

export const DATE = "2026-12-25";
export const TZ = "Asia/Tokyo";
/** 営業日の «0:00 からの分» → エポックミリ秒 */
export const at = (minute: number, date = DATE) => toInstant(date, minute, TZ).getTime();
/** "18:30" → エポックミリ秒 */
export const hm = (time: string, date = DATE) => {
	const [hour, minute] = time.split(":").map(Number);
	return at(hour * 60 + minute, date);
};

export const settings: LedgerSettings = {
	slotMinutes: 15,
	turnoverMinutes: 0,
	dayEndHour: 29,
	defaultDurationMinutes: 120,
	webEnabled: true,
	webPausedUntilMs: null,
	webConfirmMode: "instant",
	webMinParty: 1,
	webMaxParty: 8,
	webLeadMinutes: 60,
	webMaxDaysAhead: 60,
	webChangeDeadlineMinutes: 180,
	holdMinutes: 5,
	arrivalMaxGroups: null,
	arrivalMaxCovers: null,
	concurrentMaxCovers: null,
	earlyMinPartyDays: null,
	holidayRule: "as_weekday",
	offlineWebGuard: "keep_last",
	offlineMinFreeTables: 1,
	autoAssignEnabled: true,
	freezeMode: "auto",
	freezeMinutesBeforeOpen: 120,
	lockMinutesBeforeStart: 60,
	overrunStepMinutes: 15,
	autoLeaveMinutesAfterPaid: 30,
	requestExpireHours: 24,
	waitlistEnabled: true,
	waitlistOfferMinutes: 15,
	lateAlertMinutes: 15,
};
export const table = (
	id: string,
	minParty: number,
	maxParty: number,
	extra: Partial<LedgerTable> = {},
): LedgerTable => ({
	id,
	areaId: null,
	seatTypeId: "hall",
	name: id,
	minParty,
	maxParty,
	earlyMinParty: null,
	priority: 100,
	isShared: false,
	isWebSellable: true,
	isActive: true,
	posX: 0,
	posY: 0,
	width: 100,
	height: 100,
	rotation: 0,
	shape: "rect",
	sortOrder: 0,
	...extra,
});
export const dinner: ServicePeriod = {
	id: "dinner",
	name: "ディナー",
	daysOfWeek: [0, 1, 2, 3, 4, 5, 6],
	startMinute: 17 * 60,
	endMinute: 24 * 60,
	lastEntryMinute: 22 * 60,
	isWebOpen: true,
};

export function store(
	overrides: {
		tables?: LedgerTable[];
		settings?: Partial<LedgerSettings>;
		state?: Partial<LedgerState>;
		durationRules?: DurationRule[];
	} = {},
): LedgerState {
	const base = buildLedgerState({
		storeId: "store",
		serviceDate: DATE,
		timeZone: TZ,
		isHoliday: false,
		seq: 0,
		settings: { ...settings, ...overrides.settings },
		periods: [dinner],
		overrides: [],
		durationRules: overrides.durationRules ?? [],
		areas: [],
		seatTypes: [
			{ id: "hall", name: "ホール", kind: "table", isWebVisible: true, isSmoking: false, sortOrder: 0 },
			{ id: "room", name: "個室", kind: "private_room", isWebVisible: true, isSmoking: false, sortOrder: 1 },
			{ id: "bar", name: "カウンター", kind: "counter", isWebVisible: true, isSmoking: false, sortOrder: 2 },
		],
		tables: overrides.tables ?? [
			table("T1", 1, 2),
			table("T2", 1, 2),
			table("T3", 1, 4),
			table("T4", 1, 4),
			table("R1", 2, 8, { seatTypeId: "room" }),
			table("C", 1, 6, { seatTypeId: "bar", isShared: true, shape: "counter", priority: 900 }),
		],
		groups: [{ id: "G34", name: "T3+T4", tableIds: ["T3", "T4"], minParty: 5, maxParty: 8, priority: 200 }],
		courses: [],
		reservations: [],
		seats: [],
		courseLines: [],
		blocks: [],
		waitlist: [],
		sections: [],
		inbox: [],
		day: null,
	});
	return { ...base, ...overrides.state };
}

let sequence = 0;
export const staff = (overrides: Partial<LedgerContext> = {}): LedgerContext => ({
	nowMs: hm("12:00"),
	actor: { kind: "staff", id: "staff-1", name: "店の人" },
	channel: "staff",
	batchId: `batch-${++sequence}`,
	newId: () => `id-${++sequence}`,
	...overrides,
});
export const guest = (overrides: Partial<LedgerContext> = {}): LedgerContext =>
	staff({ actor: { kind: "guest", id: null, name: null }, channel: "web", ...overrides });
export const media = (overrides: Partial<LedgerContext> = {}): LedgerContext =>
	staff({ actor: { kind: "media", id: null, name: null }, channel: "media", ...overrides });
export const system = (overrides: Partial<LedgerContext> = {}): LedgerContext =>
	staff({ actor: { kind: "system", id: null, name: null }, ...overrides });

/** 通るはずの操作。変更を当て直しても同じ姿になること・元の台帳を書き換えていないことも毎回確かめる */
export function run(state: LedgerState, command: LedgerCommand, ctx: LedgerContext = staff()): Accepted {
	const before = JSON.stringify(state);
	const result = decide(state, command, ctx);
	assert.ok(result.ok, result.ok ? "" : `断られた: ${JSON.stringify(result.reason)}`);
	assert.equal(JSON.stringify(state), before, "元の台帳を書き換えた");
	assert.deepEqual(applyPatch(state, result.patch), result.state);
	assertConsistent(result.state);
	return result;
}
export function refuse(
	state: LedgerState,
	command: LedgerCommand,
	code: LedgerReasonCode,
	ctx: LedgerContext = staff(),
) {
	const result = decide(state, command, ctx);
	assert.equal(result.ok ? "通った" : result.reason.code, code);
	if (result.ok) throw new Error("unreachable");
	return result.reason;
}

export const phone = (id: string, time: string, partySize = 2, extra: object = {}): LedgerCommand => ({
	type: "reservation.create",
	id,
	code: id.toUpperCase(),
	source: "phone",
	startMs: hm(time),
	partySize,
	details: { guestName: "客", guestPhoneE164: null },
	...extra,
});
export const web = (id: string, time: string, partySize = 2, extra: object = {}): LedgerCommand =>
	({
		...(phone(id, time, partySize) as object),
		source: "store_page",
		...extra,
	}) as LedgerCommand;
export const act = (id: string, action: string, extra: object = {}): LedgerCommand =>
	({ type: "reservation.action", id, action, ...extra }) as LedgerCommand;

/** いくつかの操作を順に当てる */
export function play(state: LedgerState, ...steps: (LedgerCommand | [LedgerCommand, LedgerContext])[]): LedgerState {
	return steps.reduce((current, step) => {
		const [command, ctx] = Array.isArray(step) ? step : [step, staff()];
		return run(current, command, ctx).state;
	}, state);
}
export const tablesOf = (state: LedgerState, id: string) => (state.seats[id] ?? []).map((seat) => seat.tableId);
export const openInbox = (state: LedgerState) =>
	Object.values(state.inbox)
		.filter((item) => item.status === "open")
		.map((item) => `${item.kind}:${item.payload.code}`);

const OCCUPYING = new Set(["hold", "requested", "confirmed", "seated", "paid"]);
/** どの操作のあとでも成り立つこと */
export function assertConsistent(state: LedgerState): void {
	const byTable = new Map<string, { id: string; startMs: number; endMs: number }[]>();
	for (const [id, r] of Object.entries(state.reservations)) {
		const seats = state.seats[id] ?? [];
		const isLive = OCCUPYING.has(r.status);
		assert.ok(r.startMs < r.endMs, `${id}: 終わりが始まりより前`);
		assert.ok(r.childCount <= r.partySize, `${id}: 子どもの数`);
		assert.equal(r.isUnassigned, isLive && seats.length === 0, `${id}: 未配置の印`);
		assert.equal(new Set(seats.map((seat) => seat.tableId)).size, seats.length, `${id}: 同じ卓が 2 行`);
		for (const seat of seats) {
			const found = state.tables[seat.tableId];
			assert.ok(found, `${id}: 無い卓 ${seat.tableId}`);
			assert.ok(seat.startMs < seat.endMs, `${id}: 卓の終わりが始まりより前`);
			assert.equal(seat.isBlocking, isLive && !found.isShared, `${id}: 重なりの検査に掛けるか`);
			// DB の除外制約（ex_booking_reservation_tables_overlap）と同じ条件
			if (!seat.isBlocking || seat.allowOverlap) continue;
			const list = byTable.get(seat.tableId) ?? [];
			for (const other of list) {
				assert.ok(
					!(other.startMs < seat.endMs && seat.startMs < other.endMs),
					`${seat.tableId} で ${other.id} と ${id} が重なる`,
				);
			}
			list.push({ id, startMs: seat.startMs, endMs: seat.endMs });
			byTable.set(seat.tableId, list);
		}
		if (r.lockKind === "none") assert.equal(r.lockReason, null, `${id}: 固定していないのに理由がある`);
		if (r.lockKind === "table" && isLive) assert.ok(seats.length > 0, `${id}: 卓が無いのに卓を固定`);
	}
	for (const id of Object.keys(state.seats)) assert.ok(state.reservations[id], `予約の無い卓割り ${id}`);
}
