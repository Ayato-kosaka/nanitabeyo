import { expect, it } from "vitest";
import { bookedOf, seatingTodo } from "./booked";
import { boundsOf, floorAt, placeOf, scaleFor } from "./floor";
import { hm, phone, play } from "./testing";

it("予定の時刻を過ぎても、退店を押すまでは «いる» と出す", () => {
	const { state } = play([phone("a", "18:00")]);
	const table = state.seats.a![0]!.tableId;
	const at = (from: typeof state, time: string) => floorAt(from, hm(time)).find((item) => item.table.id === table)!;
	expect(at(state, "17:30").now).toEqual([]);
	expect(at(state, "17:30").next?.reservation.id).toBe("a");
	expect(at(state, "18:30").now.map((seat) => seat.reservation.id)).toEqual(["a"]);
	// 来ていない組は、予定の時刻が過ぎれば卓を空ける
	expect(at(state, "22:00").now).toEqual([]);
	const seated = play([{ type: "reservation.action", id: "a", action: "seat" }], state, hm("18:00")).state;
	expect(at(seated, "22:00").now.map((seat) => seat.reservation.id)).toEqual(["a"]);
	const left = play([{ type: "reservation.action", id: "a", action: "leave" }], seated, hm("19:00")).state;
	expect(at(left, "19:01").now).toEqual([]);
});

it("組数は取り消しを数えず、まだ確かめていない日は «変わった所» を 0 件にする", () => {
	const first = play([phone("a", "18:00"), phone("b", "19:00", 3)]).state;
	expect(bookedOf(first)).toEqual({ groups: 2, covers: 5, walkIns: { groups: 0, covers: 0 } });
	expect(seatingTodo(first)).toEqual({ loose: 0, changed: 0, isWaiting: false });
	const { state } = play(
		[{ type: "day.freeze" }, { type: "reservation.action", id: "b", action: "cancel", cancelledBy: "guest" }],
		first,
	);
	expect(bookedOf(state)).toMatchObject({ groups: 1, covers: 2 });
	const walkIn = play([{ type: "walk_in.seat", id: "w", code: "w", partySize: 4 }], state).state;
	expect(bookedOf(walkIn)).toEqual({ groups: 1, covers: 2, walkIns: { groups: 1, covers: 4 } });
	expect(seatingTodo(state).changed).toBe(1);
});

it("フロアの卓は枠の中に収まり、重ならず、画面の形に合わせて引き伸ばさない", () => {
	const { state } = play([]);
	const areaId = Object.values(state.tables)[0]!.areaId;
	const tables = Object.values(state.tables).filter((table) => table.areaId === areaId && table.shape !== "round");
	const bounds = boundsOf(tables);
	for (const box of [
		{ width: 1200, height: 640 },
		{ width: 760, height: 900 },
	]) {
		const scale = scaleFor(tables, box);
		const places = tables.map((table) => placeOf(table, bounds, scale));
		for (const place of places) {
			expect(place.left).toBeGreaterThanOrEqual(0);
			expect(place.top).toBeGreaterThanOrEqual(0);
		}
		const isOverlapping = places.some((a, i) =>
			places.some(
				(b, k) =>
					k > i &&
					a.left < b.left + b.width &&
					b.left < a.left + a.width &&
					a.top < b.top + b.height &&
					b.top < a.top + a.height,
			),
		);
		expect(isOverlapping).toBe(false);
	}
	// 縦に長い画面でも、卓の縦横比と間隔は変えない
	const tall = scaleFor(tables, { width: 760, height: 1400 });
	expect(tall).toBe(scaleFor(tables, { width: 760, height: 900 }));
	const [table] = tables;
	const place = placeOf(table!, bounds, tall);
	expect(place.width / place.height).toBeCloseTo(table!.width / table!.height);
});

it("横に長いカウンターの高さに合わせて、図の全体を画面の外まで広げない", () => {
	const [base] = Object.values(play([]).state.tables);
	const at = (id: string, posX: number, posY: number, width: number, height: number) => ({
		...base!,
		id,
		posX,
		posY,
		width,
		height,
	});
	const tables = [
		at("counter", 0, 0, 880, 70),
		...[0, 1, 2, 3, 4].map((index) => at(`table-${index}`, index * 180, 90, 160, 90)),
	];
	const portrait = { width: 756, height: 800 };
	expect(boundsOf(tables).width * scaleFor(tables, portrait)).toBeLessThanOrEqual(portrait.width);
	// 狭い画面では、卓の文字が読める大きさのまま横へ送る
	expect(scaleFor(tables, { width: 390, height: 500 }) * 90).toBeGreaterThanOrEqual(66);
});
