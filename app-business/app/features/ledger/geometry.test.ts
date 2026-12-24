import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LedgerState, Reservation } from "@shared/domain/ledger/types";
import { DemoServer } from "../../offline/demo/localTransport";
import { buildAxis, buildLanes, laneAt, laneTops, minuteOfX, xOfMinute } from "./geometry";
import { createCommandOf, defaultMinute, newReservationCode } from "./newReservation";
import { canPlace, tableNames, tableSetFor } from "./tableSet";

let state: LedgerState;
let nowMs: number;
beforeEach(async () => {
	vi.useFakeTimers({ now: Date.parse("2026-12-24T09:50:00Z"), toFake: ["Date"] });
	const server = new DemoServer(`geometry-${crypto.randomUUID()}`, "standard");
	({ state } = await server.transport.snapshot(server.today()));
	nowMs = server.nowMs();
});
afterEach(() => vi.useRealTimers());

const withRow = (row: Reservation, tableIds: readonly string[]): LedgerState => ({
	...state,
	reservations: { ...state.reservations, [row.id]: row },
	seats: {
		...state.seats,
		[row.id]: tableIds.map((tableId) => ({ ...Object.values(state.seats).flat()[0]!, reservationId: row.id, tableId })),
	},
});
const anyRow = () =>
	Object.values(state.reservations).find((row) => row.serviceDate === state.serviceDate && row.status === "confirmed")!;

describe("時刻と位置", () => {
	it("位置 → 時刻 → 位置で元に戻る（どの倍率でも）", () => {
		for (const width of [24, 36, 48, 72]) {
			const axis = buildAxis(state, width);
			for (const minute of [axis.startMinute, 18 * 60 + 15, 23 * 60 + 45]) {
				expect(minuteOfX(axis, xOfMinute(axis, minute), 15)).toBe(minute);
			}
		}
	});
	it("営業時間より早い予約・遅い予約があれば、そこまで広げる", () => {
		const row = anyRow();
		const early = { ...row, id: "early", startMs: row.startMs - 12 * 3_600_000 };
		expect(buildAxis(withRow(early, []), 36).startMinute).toBeLessThan(buildAxis(state, 36).startMinute);
	});
	it("縦の位置から卓の段が決まる", () => {
		const tops = [0, 52, 156, 208];
		expect([0, 51, 52, 155, 156, 999].map((y) => laneAt(tops, y))).toEqual([0, 0, 1, 1, 2, 2]);
	});
});

describe("段の並び", () => {
	it("同じ卓で時間の重なる予約は、段を分けて両方見せる", () => {
		const row = anyRow();
		const { lanes } = buildLanes(withRow({ ...row, id: "twin" }, [state.seats[row.id]![0]!.tableId]));
		const lane = lanes.find((item) => item.cards.some((card) => card.reservation.id === "twin"))!;
		expect(lane.rows).toBeGreaterThanOrEqual(1);
		for (const a of lane.cards) {
			for (const b of lane.cards) {
				if (a !== b && a.row === b.row) expect(a.endMs <= b.startMs || b.endMs <= a.startMs).toBe(true);
			}
		}
		expect(laneTops(lanes).at(-1)).toBeGreaterThanOrEqual(lanes.length * 52);
	});
	it("取り消した予約は卓にも卓未定にも出さない。帰った組は卓未定に出さない", () => {
		const row = anyRow();
		const shown = (status: Reservation["status"]) => {
			const { lanes, unassigned } = buildLanes(withRow({ ...row, id: "x", status }, []));
			return (
				[...lanes.flatMap((lane) => lane.cards), ...unassigned.cards].some((card) => card.reservation.id === "x") ||
				unassigned.hidden.some((item) => item.id === "x")
			);
		};
		expect(shown("cancelled")).toBe(false);
		expect(shown("left")).toBe(false);
		expect(shown("confirmed")).toBe(true);
	});
	it("卓未定が多くても 2 段まで。残りは «ほか n 件» に回し、件数は減らさない", () => {
		const row = anyRow();
		let crowded = state;
		for (let i = 0; i < 6; i++)
			crowded = { ...crowded, reservations: { ...crowded.reservations, [`w${i}`]: { ...row, id: `w${i}` } } };
		const { unassigned } = buildLanes(crowded);
		expect(unassigned.rows).toBe(2);
		const shown = [...unassigned.cards.map((card) => card.reservation), ...unassigned.hidden];
		expect(shown.filter((item) => item.id.startsWith("w"))).toHaveLength(6);
	});
});

describe("卓を選ぶ", () => {
	const free = () => ({ startMs: nowMs + 3_600_000, endMs: nowMs + 9_000_000 });
	it("1 卓で足りれば、その卓だけ。足りなければ組にする", () => {
		expect(tableSetFor(state, "t-T6", 2, free())).toEqual(["t-T6"]);
		const group = state.groups[0]!;
		const single = state.tables[group.tableIds[0]!]!;
		const set = tableSetFor(state, single.id, single.maxParty + 1, free());
		expect(set.length).toBeGreaterThan(1);
		expect(set).toContain(single.id);
		expect(tableNames(state, set)).toContain("+");
	});
	it("ふさがっている卓と、入りきらない卓には置けない", () => {
		const row = anyRow();
		const other = Object.values(state.reservations).find(
			(item) => item.id !== row.id && item.status === "confirmed" && state.seats[item.id]?.length === 1,
		)!;
		expect(canPlace(state, { ...row, partySize: 1 }, state.seats[other.id]![0]!.tableId, other)).toBe(false);
		expect(canPlace(state, { ...row, partySize: 1 }, "t-T6", free())).toBe(true);
		expect(canPlace(state, { ...row, partySize: 99 }, "t-T6", free())).toBe(false);
	});
});

describe("予約を入れる面", () => {
	it("今日なら、いまより前の時刻を最初に入れておかない", () => {
		expect(defaultMinute(state, nowMs, true, 2)).toBeGreaterThanOrEqual(18 * 60 + 45);
	});
	it("名前と電話が空でも入れられる。空は空のまま送る（空文字で保存しない）", () => {
		const command = createCommandOf(
			state,
			{
				partySize: 2,
				minute: 1140,
				tableIds: null,
				durationMinutes: null,
				name: " ",
				phone: "",
				allergies: [],
				staffNote: "",
			},
			{ id: "r", code: "c" },
		);
		expect(command.details).toMatchObject({ guestName: null, guestPhoneE164: null, staffNote: null });
	});
	it("予約番号に、読み上げで聞き違える文字を入れない", () => {
		const codes = Array.from({ length: 200 }, newReservationCode).join("");
		expect(codes).not.toMatch(/[0O1IL8B5S2Z]/);
	});
});
