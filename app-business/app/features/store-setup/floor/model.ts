import type {
	FloorArea,
	FloorGroup,
	FloorInput,
	FloorSeatType,
	FloorTable,
	StoreFloor,
} from "@shared/contracts/stores";

/** 配置図の升目。指で置いても、隣の卓とそろう */
export const GRID = 10;
export const NEW_AREA = { width: 1200, height: 700 };
const GAP = 30;
const MARGIN = 40;

export type Box = { x: number; y: number; width: number; height: number };
export type Decoration = FloorArea["decorations"][number];

export const toFloorInput = ({ upcoming: _upcoming, ...rows }: StoreFloor): FloorInput => rows;

const snap = (value: number) => Math.round(value / GRID) * GRID;
const clamp = (value: number, max: number) => Math.min(Math.max(0, value), Math.max(0, max));

/** 動かした後の位置。升目にそろえ、店の外へ出さない */
export const moveBox = (box: Box, dx: number, dy: number, area: Pick<FloorArea, "width" | "height">): Box => ({
	...box,
	x: clamp(snap(box.x + dx), area.width - box.width),
	y: clamp(snap(box.y + dy), area.height - box.height),
});
export const boxOf = (table: FloorTable): Box => ({
	x: table.posX,
	y: table.posY,
	width: table.width,
	height: table.height,
});

const isOverlapping = (a: Box, b: Box, gap: number) =>
	a.x < b.x + b.width + gap && b.x < a.x + a.width + gap && a.y < b.y + b.height + gap && b.y < a.y + a.height + gap;

/** 卓が重なっているか（置き間違いに気づけるように印を付ける。保存は止めない） */
export function overlappingIds(tables: readonly FloorTable[]): ReadonlySet<string> {
	const ids = new Set<string>();
	tables.forEach((table, index) => {
		for (const other of tables.slice(index + 1)) {
			if (isOverlapping(boxOf(table), boxOf(other), 0)) ids.add(table.id).add(other.id);
		}
	});
	return ids;
}

/** 空いている所を左上から探して並べる。入りきらなければ、店の形を下へ広げる */
export function placeNew(
	count: number,
	size: Pick<Box, "width" | "height">,
	taken: readonly Box[],
	area: Pick<FloorArea, "width" | "height">,
): { boxes: Box[]; height: number } {
	const boxes: Box[] = [];
	let y = MARGIN;
	while (boxes.length < count) {
		for (let x = MARGIN; x + size.width <= area.width - MARGIN && boxes.length < count; x += GRID) {
			const box = { x, y, ...size };
			if (![...taken, ...boxes].some((other) => isOverlapping(box, other, GAP))) boxes.push(box);
		}
		y += GRID;
	}
	const bottom = Math.max(...boxes.map((box) => box.y + box.height)) + MARGIN;
	return { boxes, height: Math.max(area.height, Math.ceil(bottom / 100) * 100) };
}

/** 人数から決める、卓の大きさ */
export function sizeFor(maxParty: number, shape: FloorTable["shape"]): Pick<Box, "width" | "height"> {
	if (shape === "counter") return { width: Math.min(1000, Math.max(120, maxParty * 60)), height: 70 };
	if (maxParty <= 2) return { width: 110, height: 90 };
	if (maxParty <= 4) return { width: 130, height: 130 };
	if (maxParty <= 6) return { width: 180, height: 130 };
	return { width: 230, height: 130 };
}

/** «T1, T2» の続きの番号。店が付けた名前とぶつからない所から始める */
export function nextNames(prefix: string, count: number, used: readonly string[]): string[] {
	const names = new Set(used);
	const names_: string[] = [];
	for (let n = 1; names_.length < count; n++) {
		const name = `${prefix}${n}`;
		if (!names.has(name)) names_.push(name);
	}
	return names_;
}

export type NewTables = {
	count: number;
	prefix: string;
	seatTypeId: string;
	minParty: number;
	maxParty: number;
	shape: FloorTable["shape"];
};
export function addTables(floor: StoreFloor, areaId: string, input: NewTables): { floor: StoreFloor; ids: string[] } {
	const area = floor.areas.find((item) => item.id === areaId)!;
	const inArea = floor.tables.filter((table) => table.areaId === areaId && table.isActive).map(boxOf);
	const size = sizeFor(input.maxParty, input.shape);
	const { boxes, height } = placeNew(input.count, size, [...inArea, ...area.decorations], area);
	const names =
		input.count === 1 && input.prefix !== "" && !floor.tables.some((table) => table.name === input.prefix)
			? [input.prefix]
			: nextNames(
					input.prefix,
					input.count,
					floor.tables.map((table) => table.name),
				);
	const tables = boxes.map(
		(box, index): FloorTable => ({
			id: crypto.randomUUID(),
			areaId,
			seatTypeId: input.seatTypeId,
			name: names[index]!,
			minParty: input.minParty,
			maxParty: input.maxParty,
			earlyMinParty: null,
			priority: 100,
			isShared: input.shape === "counter",
			isWebSellable: true,
			isActive: true,
			posX: box.x,
			posY: box.y,
			width: box.width,
			height: box.height,
			rotation: 0,
			shape: input.shape,
		}),
	);
	return {
		floor: {
			...floor,
			areas: floor.areas.map((item) => (item.id === areaId ? { ...item, height } : item)),
			tables: [...floor.tables, ...tables],
		},
		ids: tables.map((table) => table.id),
	};
}

export const patchTables = (floor: StoreFloor, ids: readonly string[], patch: Partial<FloorTable>): StoreFloor => ({
	...floor,
	tables: floor.tables.map((table) => (ids.includes(table.id) ? { ...table, ...patch } : table)),
});

/** 卓を消す。その卓の入っていた組も消える */
export function removeTables(floor: StoreFloor, ids: readonly string[]): StoreFloor {
	return {
		...floor,
		tables: floor.tables.filter((table) => !ids.includes(table.id)),
		groups: floor.groups.filter((group) => !group.tableIds.some((id) => ids.includes(id))),
	};
}

export function setGroup(
	floor: StoreFloor,
	tableIds: readonly string[],
	party: Pick<FloorGroup, "minParty" | "maxParty">,
) {
	const isSame = (group: FloorGroup) =>
		group.tableIds.length === tableIds.length && group.tableIds.every((id) => tableIds.includes(id));
	const existing = floor.groups.find(isSame);
	return {
		...floor,
		groups: existing
			? floor.groups.map((group) => (group === existing ? { ...group, ...party } : group))
			: [...floor.groups, { id: crypto.randomUUID(), name: null, tableIds: [...tableIds], ...party }],
	};
}

export type FloorIssue = {
	id: string;
	problem: "no_name" | "same_name" | "party_order" | "no_type_name" | "no_area_name";
};
/** 直す所。保存の前に API と同じ見方で確かめる */
export function floorIssues(floor: StoreFloor): FloorIssue[] {
	const issues: FloorIssue[] = [];
	const names = new Map<string, number>();
	const active = floor.tables.filter((table) => table.isActive);
	for (const table of active) names.set(table.name.trim(), (names.get(table.name.trim()) ?? 0) + 1);
	for (const table of active) {
		if (table.name.trim() === "") issues.push({ id: table.id, problem: "no_name" });
		else if (names.get(table.name.trim())! > 1) issues.push({ id: table.id, problem: "same_name" });
		if (table.minParty > table.maxParty) issues.push({ id: table.id, problem: "party_order" });
	}
	for (const type of floor.seatTypes) {
		if (type.name.trim() === "") issues.push({ id: type.id, problem: "no_type_name" });
	}
	for (const area of floor.areas) {
		if (area.name.trim() === "") issues.push({ id: area.id, problem: "no_area_name" });
	}
	return issues;
}

/** 使っている卓のある種類は消せない */
export const isTypeUsed = (floor: StoreFloor, type: FloorSeatType) =>
	floor.tables.some((table) => table.seatTypeId === type.id);
