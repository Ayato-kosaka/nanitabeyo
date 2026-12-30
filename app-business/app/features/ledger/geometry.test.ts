import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LedgerState, Reservation } from "@shared/domain/ledger/types";
import { DemoServer } from "../../offline/demo/localTransport";
import { findMovable, findRoom } from "../../offline/demo/testing";
import {
	buildAxis,
	buildLanes,
	clockAt,
	coversByHour,
	laneAt,
	laneTops,
	minuteAt,
	minuteOfX,
	startMinuteFor,
	xOfMinute,
	zoomsFor,
} from "./geometry";
import { defaultMinute } from "./booking/defaultMinute";
import { createCommandOf, emptyDraft } from "./booking/draft";
import { newReservationCode } from "./booking/newReservationCode";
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
	it("前日から続いて、営業の開始までに終わる予約は、段に入れない", () => {
		const axis = buildAxis(state, 24);
		const row = anyRow();
		const seat = state.seats[row.id]![0]!;
		const at = (minute: number) => axis.zeroMs + minute * 60_000;
		const withPrevious = (endMinute: number) => {
			const range = { startMs: at(axis.startMinute - 180), endMs: at(endMinute) };
			const before = { ...row, id: "before", serviceDate: "2026-12-23", ...range };
			const next = withRow(before, [seat.tableId]);
			const seats = { ...next.seats, before: next.seats.before!.map((one) => ({ ...one, ...range })) };
			return buildLanes({ ...next, seats }, axis).lanes.flatMap((lane) =>
				lane.cards.map((card) => card.reservation.id),
			);
		};
		expect(withPrevious(axis.startMinute)).not.toContain("before");
		expect(withPrevious(axis.startMinute + 30)).toContain("before");
	});

	it("最も小さい倍率は、営業時間が画面の右端まで収まる幅にする", () => {
		const axis = buildAxis(state, 24);
		const slots = (axis.endMinute - axis.startMinute) / 15;
		const [least, ...rest] = zoomsFor(1500, axis);
		expect(least! * slots).toBeLessThanOrEqual(1500);
		expect(least! * slots).toBeGreaterThan(1500 - slots * 0.02);
		expect(rest.every((zoom) => zoom > least!)).toBe(true);
		// 狭い画面では、文字が読める倍率のまま横へ送る
		expect(zoomsFor(300, axis)[0]! * slots).toBeGreaterThan(300);
	});

	it("開いたときの左端は必ず正時にし、狭い画面では現在の時刻を含む 1 時間から見せる", () => {
		const axis = buildAxis(state, 36);
		const at = (minute: number) => axis.zeroMs + minute * 60_000;
		const evening = 19 * 60 + 31;
		expect(startMinuteFor(axis, at(evening), 1500)).toBe(18 * 60);
		expect(startMinuteFor(axis, at(evening), 300)).toBe(19 * 60);
		// 正時を過ぎた直後は、着席中の組が隠れないように前の 1 時間から見せる
		expect(startMinuteFor(axis, at(19 * 60 + 5), 300)).toBe(18 * 60);
		// 営業の開始より前は、開始の時刻に合わせる
		expect(startMinuteFor(axis, at(axis.startMinute - 90), 300)).toBe(axis.startMinute);
		for (let minute = axis.startMinute; minute < axis.endMinute; minute += 7) {
			const start = startMinuteFor(axis, at(minute), 300);
			expect(start % 60).toBe(0);
			expect(start).toBeLessThanOrEqual(minuteAt(axis, at(minute)));
		}
	});

	it("着席の時刻に、秒とミリ秒を表示しない", () => {
		const axis = buildAxis(state, 24);
		const at = axis.zeroMs + (19 * 60 + 10) * 60_000;
		expect([at, at + 3_791.2, at + 59_999].map((ms) => clockAt(axis, ms))).toEqual(["19:10", "19:10", "19:10"]);
	});

	it("時間帯ごとの人数に、仮予約とキャンセルを含めない", () => {
		const axis = buildAxis(state, 24);
		const sum = (from: LedgerState) => [...coversByHour(from, axis).values()].reduce((a, b) => a + b, 0);
		const row = anyRow();
		const total = sum(state);
		for (const status of ["hold", "cancelled"] as const) {
			const next = { ...state, reservations: { ...state.reservations, [row.id]: { ...row, status } } };
			expect(sum(next)).toBe(total - row.partySize);
		}
		const waiting = {
			...state,
			reservations: { ...state.reservations, [row.id]: { ...row, status: "requested" as const } },
		};
		expect(sum(waiting)).toBe(total);
	});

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
	it("1 卓で足りれば、その卓だけ。足りなければ組にする", () => {
		const { startMs, tableIds } = findRoom(state, nowMs);
		const range = { startMs, endMs: startMs + 7_200_000 };
		expect(tableSetFor(state, tableIds[0], 2, range)).toEqual([tableIds[0]]);
		const group = state.groups[0]!;
		const single = state.tables[group.tableIds[0]!]!;
		const set = tableSetFor(state, single.id, single.maxParty + 1, range);
		expect(set.length).toBeGreaterThan(1);
		expect(set).toContain(single.id);
		expect(tableNames(state, set)).toContain("+");
	});
	it("ふさがっている卓と、入りきらない卓には置けない", () => {
		const { row, free, taken } = findMovable(state, nowMs);
		expect(canPlace(state, row, free, row)).toBe(true);
		expect(canPlace(state, row, taken, row)).toBe(false);
		expect(canPlace(state, { ...row, partySize: 99 }, free, row)).toBe(false);
	});
});

describe("予約を入れる面", () => {
	it("今日なら、いまより前の時刻を最初に入れておかない", () => {
		expect(
			defaultMinute(state, nowMs, true, emptyDraft({ partySize: 2, minute: 0, tableId: null })),
		).toBeGreaterThanOrEqual(18 * 60 + 45);
	});
	it("名前と電話が空でも入れられる。空は空のまま送る（空文字で保存しない）", () => {
		const command = createCommandOf(
			state,
			{ ...emptyDraft({ partySize: 2, minute: 1140, tableId: null }), name: " " },
			null,
			{ id: "r", code: "c" },
		);
		expect(command.details).toMatchObject({ guestName: null, guestPhoneE164: null, staffNote: null });
	});
	it("予約番号に、読み上げで聞き違える文字を入れない", () => {
		const codes = Array.from({ length: 200 }, newReservationCode).join("");
		expect(codes).not.toMatch(/[0O1IL8B5S2Z]/);
	});
});
