import { describe, expect, it } from "vitest";
import type { StoreFloor } from "@shared/contracts/stores";
import { addTables, floorIssues, moveBox, nextNames, overlappingIds, placeNew, removeTables, setGroup } from "./model";

const AREA = "a";
const TYPE = "t";
const empty: StoreFloor = {
	revision: "1",
	areas: [{ id: AREA, name: "フロア", width: 1200, height: 500, decorations: [] }],
	seatTypes: [{ id: TYPE, name: "テーブル", kind: "table", isWebVisible: true, isSmoking: false }],
	tables: [],
	groups: [],
	upcoming: {},
};
const four = { count: 4, prefix: "T", seatTypeId: TYPE, minParty: 1, maxParty: 4, shape: "rect" as const };

describe("配置図", () => {
	it("まとめて足した卓は、重ならず、名前が続き番号になる", () => {
		const { floor } = addTables(empty, AREA, four);
		expect(floor.tables.map((table) => table.name)).toEqual(["T1", "T2", "T3", "T4"]);
		expect(overlappingIds(floor.tables).size).toBe(0);
		const more = addTables(floor, AREA, { ...four, count: 30 }).floor;
		expect(more.tables).toHaveLength(34);
		expect(overlappingIds(more.tables).size).toBe(0);
		expect(floorIssues(more)).toEqual([]);
	});
	it("入りきらない数を足すと、店の形が下へ広がる", () => {
		const { boxes, height } = placeNew(40, { width: 230, height: 130 }, [], { width: 1200, height: 500 });
		expect(height).toBeGreaterThan(500);
		expect(Math.max(...boxes.map((box) => box.y + box.height))).toBeLessThanOrEqual(height);
	});
	it("続きの番号は、もう使っている名前を飛ばす", () => {
		expect(nextNames("T", 3, ["T2", "A1"])).toEqual(["T1", "T3", "T4"]);
	});
	it("動かすと升目にそろい、店の外へは出ない", () => {
		const box = { x: 100, y: 100, width: 100, height: 100 };
		expect(moveBox(box, 13, -4, { width: 1200, height: 500 })).toMatchObject({ x: 110, y: 100 });
		expect(moveBox(box, 9999, 9999, { width: 1200, height: 500 })).toMatchObject({ x: 1100, y: 400 });
		expect(moveBox(box, -9999, -9999, { width: 1200, height: 500 })).toMatchObject({ x: 0, y: 0 });
	});
	it("卓を消すと、その卓のつなげる組も消える。同じ組は 2 つ作らない", () => {
		const { floor, ids } = addTables(empty, AREA, four);
		const grouped = setGroup(floor, [ids[0]!, ids[1]!], { minParty: 5, maxParty: 8 });
		const again = setGroup(grouped, [ids[1]!, ids[0]!], { minParty: 5, maxParty: 7 });
		expect(again.groups).toHaveLength(1);
		expect(again.groups[0]!.maxParty).toBe(7);
		expect(removeTables(again, [ids[0]!]).groups).toEqual([]);
	});
	it("同じ名前・空の名前・逆の人数を見つける。使わない卓は見ない", () => {
		const { floor } = addTables(empty, AREA, four);
		const [a, b, c, d] = floor.tables;
		const broken = {
			...floor,
			tables: [a!, { ...b!, name: "T1" }, { ...c!, name: " ", minParty: 9 }, { ...d!, name: "T1", isActive: false }],
		};
		expect(floorIssues(broken).map((issue) => issue.problem)).toEqual([
			"same_name",
			"same_name",
			"no_name",
			"party_order",
		]);
	});
});
