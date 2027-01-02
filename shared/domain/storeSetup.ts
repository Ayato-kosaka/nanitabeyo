/**
 * #2194 はじめての設定（7 つの入力から、予約を受けられる状態まで）の型と、公開できる条件。
 *
 * 【設計】
 * - 業態と席の数だけを聞き、滞在の長さ・締切・卓の名前・つなげる組・配置図はここから作る。
 *   画面の «こうなります» と API の保存が同じ関数を使うので、見せたものと違うものはできない。
 * - 型はあくまで出発点で、作った後はふつうの設定として 1 つずつ直せる。
 */
import type { HoursSlot } from "./storeHours";
import { emptyWeek } from "./storeHours";
import { TABLE_GAP, tableSizeOf } from "./tableSize";

export const SETUP_STEPS = ["verify", "agreement", "hours", "seats", "reception", "contacts", "trial"] as const;
export type SetupStep = (typeof SETUP_STEPS)[number];
export type SetupStepState = "done" | "skipped" | "todo";

// ---- 公開できる条件 ----

export const PUBLISH_CHECKS = [
	"verified",
	"agreement",
	"open_slots",
	"seat_types",
	"phone",
	"alert_delivered",
	"not_closed",
] as const;
export type PublishCheck = (typeof PUBLISH_CHECKS)[number];
/** 足りないものを直す所。画面はここへ案内する */
export const PUBLISH_CHECK_STEP: Readonly<Record<PublishCheck, SetupStep | null>> = {
	verified: "verify",
	agreement: "agreement",
	open_slots: "hours",
	seat_types: "seats",
	phone: "verify",
	alert_delivered: "contacts",
	not_closed: null,
};

// ---- 業態の型 ----

export const BUSINESS_TYPES = ["izakaya", "restaurant", "cafe", "bar", "sushi"] as const;
export type BusinessType = (typeof BUSINESS_TYPES)[number];

export type ReceptionTemplate = {
	defaultDurationMinutes: number;
	/** 人数ごとの滞在。上から順に見る */
	durations: readonly { minParty: number; maxParty: number; durationMinutes: number }[];
	turnoverMinutes: number;
	webConfirmMode: "instant" | "request";
	webMaxParty: number;
	webLeadMinutes: number;
	webChangeDeadlineMinutes: number;
	lastEntryMinutesBefore: number;
};
const base: ReceptionTemplate = {
	defaultDurationMinutes: 120,
	durations: [
		{ minParty: 1, maxParty: 4, durationMinutes: 120 },
		{ minParty: 5, maxParty: 99, durationMinutes: 150 },
	],
	turnoverMinutes: 15,
	webConfirmMode: "instant",
	webMaxParty: 8,
	webLeadMinutes: 60,
	webChangeDeadlineMinutes: 180,
	lastEntryMinutesBefore: 90,
};
export const RECEPTION_TEMPLATES: Readonly<Record<BusinessType, ReceptionTemplate>> = {
	izakaya: base,
	restaurant: { ...base, webMaxParty: 6, webLeadMinutes: 120, lastEntryMinutesBefore: 120 },
	cafe: {
		...base,
		defaultDurationMinutes: 90,
		durations: [{ minParty: 1, maxParty: 99, durationMinutes: 90 }],
		turnoverMinutes: 0,
		webMaxParty: 6,
		webLeadMinutes: 30,
		webChangeDeadlineMinutes: 60,
		lastEntryMinutesBefore: 60,
	},
	bar: { ...base, webMaxParty: 6, webLeadMinutes: 30, webChangeDeadlineMinutes: 60, lastEntryMinutesBefore: 60 },
	sushi: {
		...base,
		durations: [{ minParty: 1, maxParty: 99, durationMinutes: 120 }],
		webMaxParty: 6,
		webLeadMinutes: 180,
		webChangeDeadlineMinutes: 1440,
		lastEntryMinutesBefore: 120,
	},
};

export const HOURS_PATTERNS = ["night", "lunch_and_night", "all_day"] as const;
export type HoursPattern = (typeof HOURS_PATTERNS)[number];
const PATTERN_SLOTS: Readonly<Record<HoursPattern, readonly HoursSlot[]>> = {
	night: [{ openMinute: 17 * 60, closeMinute: 23 * 60 }],
	lunch_and_night: [
		{ openMinute: 11 * 60 + 30, closeMinute: 14 * 60 + 30 },
		{ openMinute: 17 * 60 + 30, closeMinute: 22 * 60 },
	],
	all_day: [{ openMinute: 11 * 60, closeMinute: 21 * 60 }],
};
/** 型から 1 週間を作る。`closedDays` は定休日 */
export const weekFromPattern = (pattern: HoursPattern, closedDays: readonly number[]): HoursSlot[][] =>
	emptyWeek().map((_, day) => (closedDays.includes(day) ? [] : PATTERN_SLOTS[pattern].map((slot) => ({ ...slot }))));

// ---- 席 ----

export type SeatCounts = {
	/** カウンターの席数 */
	counterSeats: number;
	/** 2 名卓の数 */
	tablesOfTwo: number;
	/** 4 名卓の数 */
	tablesOfFour: number;
	privateRooms: number;
	/** 個室 1 つに入れる人数 */
	privateRoomSeats: number;
};
export const SEAT_LIMITS = { counterSeats: 60, tablesOfTwo: 60, tablesOfFour: 60, privateRooms: 20 } as const;

type SeatKind = "table" | "counter" | "private_room";
export type PlannedTable = {
	name: string;
	kind: SeatKind;
	minParty: number;
	maxParty: number;
	isShared: boolean;
	shape: "rect" | "counter";
	priority: number;
	posX: number;
	posY: number;
	width: number;
	height: number;
};
export type FloorPlan = {
	width: number;
	height: number;
	seatTypes: { kind: SeatKind; name: string }[];
	tables: PlannedTable[];
	/** つなげて使える組。`tableNames` は隣どうし */
	groups: { tableNames: string[]; minParty: number; maxParty: number }[];
};

const WIDTH = 1200;
const MARGIN = 40;
const KIND_NAMES: Readonly<Record<SeatKind, string>> = {
	table: "テーブル",
	counter: "カウンター",
	private_room: "個室",
};

/** 席の数から、卓の名前・つなげる組・簡単な配置図を作る */
export function planFloor(counts: SeatCounts): FloorPlan {
	const tables: PlannedTable[] = [];
	const groups: FloorPlan["groups"] = [];
	let y = MARGIN;
	/** 同じ大きさの卓を、折り返しながら左から並べる */
	const placeRow = (count: number, size: Size, make: (index: number) => Omit<PlannedTable, Box>) => {
		if (count === 0) return;
		const { width, height } = size;
		const perRow = Math.floor((WIDTH - 2 * MARGIN + TABLE_GAP) / (width + TABLE_GAP));
		for (let index = 0; index < count; index++) {
			const column = index % perRow;
			if (index > 0 && column === 0) y += height + TABLE_GAP;
			tables.push({ ...make(index), posX: MARGIN + column * (width + TABLE_GAP), posY: y, width, height });
		}
		y += height + TABLE_GAP;
	};
	const pairUp = (from: number, count: number, size: number) => {
		for (let index = 0; index + 1 < count; index++) {
			const pair = tables.slice(from + index, from + index + 2);
			// 折り返した列の端と端は隣ではない
			if (pair[0]!.posY !== pair[1]!.posY) continue;
			groups.push({ tableNames: pair.map((table) => table.name), minParty: size + 1, maxParty: size * 2 });
		}
	};
	placeRow(counts.counterSeats > 0 ? 1 : 0, tableSizeOf(counts.counterSeats, "counter"), () => ({
		name: "カウンター",
		kind: "counter",
		minParty: 1,
		maxParty: counts.counterSeats,
		isShared: true,
		shape: "counter",
		priority: 200,
	}));
	const tableRow = (first: number, count: number, size: number) => {
		const from = tables.length;
		placeRow(count, tableSizeOf(size), (index) => ({
			name: `T${first + index}`,
			kind: "table",
			minParty: 1,
			maxParty: size,
			isShared: false,
			shape: "rect",
			priority: 100,
		}));
		pairUp(from, count, size);
	};
	tableRow(1, counts.tablesOfTwo, 2);
	tableRow(1 + counts.tablesOfTwo, counts.tablesOfFour, 4);
	placeRow(counts.privateRooms, tableSizeOf(counts.privateRoomSeats), (index) => ({
		name: `個室${index + 1}`,
		kind: "private_room",
		minParty: 2,
		maxParty: Math.max(2, counts.privateRoomSeats),
		isShared: false,
		shape: "rect",
		// ふつうの卓が埋まってから使う
		priority: 300,
	}));
	const kinds = (["table", "counter", "private_room"] as const).filter((kind) => tables.some((t) => t.kind === kind));
	return {
		width: WIDTH,
		height: Math.max(500, y),
		seatTypes: kinds.map((kind) => ({ kind, name: KIND_NAMES[kind] })),
		tables,
		groups,
	};
}
type Size = { width: number; height: number };
type Box = "posX" | "posY" | "width" | "height";
