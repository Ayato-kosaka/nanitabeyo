/**
 * #2197 練習用の店。LP の «触れる台帳»・練習用の店・画面の確認・E2E が同じものを使う。
 *
 * 【設計】
 * - 種（seed）と日付が同じなら、いつ・どこで作っても同じ結果になる。
 * - 予約は作り物の行を並べるのではなく、**本物と同じ decide に 1 件ずつ通して** 作る。
 *   だから «実際には起こりえない卓割り» が混ざらず、規則を変えれば練習用の店も一緒に変わる。
 * - nowMs を渡すと、その時刻までに起きたこと（来店・会計・退店・飛び込み）が済んだ姿になる。
 * - 人の名前・電話・メールはすべて架空。電話は使われていない番号、メールは example.com だけ。
 */
import { nearestAvailable, type BookingChannel } from "../availability";
import { japaneseHolidayName } from "../holidays";
import { addDays, dayOfWeek, toInstant } from "../serviceDate";
import { dueCommands } from "./clock";
import type { CourseOrder, LedgerCommand, ReservationDetails } from "./commands";
import { decide, type LedgerContext } from "./decide";
import { buildLedgerState } from "./patch";
import { judgePlacement, reservationsOfDay, slotsOf } from "./select";
import type {
	LedgerActor,
	LedgerCourse,
	LedgerEvent,
	LedgerSettings,
	LedgerState,
	LedgerTable,
	ReservationSource,
} from "./types";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

export type DemoOptions = {
	/** 営業日（YYYY-MM-DD） */
	serviceDate: string;
	/** 同じ種なら同じ店・同じ予約 */
	seed?: number;
	/** この時刻の姿にする。省くと、その日の 19:10（いちばん混む時間） */
	nowMs?: number;
	timeZone?: string;
	/** 省くと 14 卓の練習用の店 */
	shop?: DemoShop;
	/** これから来る中に、卓の決まっていない 1 組と、入力の途中の客を残すか。省くと残す */
	hasLooseEnds?: boolean;
	/** 台帳を変えるたびに呼ぶ。履歴（reservation_events）も要るときに使う */
	onChange?: (events: readonly LedgerEvent[]) => void;
};

/** 0 以上 1 未満。同じ種なら同じ並び */
function randomOf(seed: number): () => number {
	let state = seed >>> 0;
	return () => {
		state = (state + 0x6d2b79f5) >>> 0;
		let t = state;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}
/** 文字の並びから種を作る（日付ごとに別の並びにする） */
function hashOf(text: string): number {
	let hash = 2166136261;
	for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619);
	return hash >>> 0;
}
/** API の検査（UUID）を通る ID。名前が同じなら同じ ID */
export function demoId(name: string): string {
	const random = randomOf(hashOf(name));
	const hex = Array.from({ length: 32 }, () => Math.floor(random() * 16).toString(16));
	hex[12] = "4";
	hex[16] = "89ab"[Math.floor(random() * 4)];
	const text = hex.join("");
	return [text.slice(0, 8), text.slice(8, 12), text.slice(12, 16), text.slice(16, 20), text.slice(20)].join("-");
}

const settings: LedgerSettings = {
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
	arrivalMaxGroups: 5,
	arrivalMaxCovers: null,
	concurrentMaxCovers: null,
	earlyMinPartyDays: 7,
	holidayRule: "as_sunday",
	offlineWebGuard: "keep_last",
	offlineMinFreeTables: 1,
	autoAssignEnabled: true,
	freezeMode: "manual_confirm",
	freezeMinutesBeforeOpen: 60,
	lockMinutesBeforeStart: 60,
	overrunStepMinutes: 15,
	autoLeaveMinutesAfterPaid: null,
	requestExpireHours: 24,
	waitlistEnabled: true,
	waitlistOfferMinutes: 15,
	lateAlertMinutes: 15,
};

type TableInput = Pick<LedgerTable, "name" | "minParty" | "maxParty" | "posX" | "posY" | "width" | "height"> &
	Partial<LedgerTable>;

const areaIds = { hall: demoId("area:hall"), room: demoId("area:room") };
const seatTypeIds = {
	table: demoId("seat:table"),
	counter: demoId("seat:counter"),
	room: demoId("seat:room"),
	terrace: demoId("seat:terrace"),
};
const tableInputs: readonly TableInput[] = [
	{ name: "T1", minParty: 1, maxParty: 2, posX: 60, posY: 60, width: 110, height: 90 },
	{ name: "T2", minParty: 1, maxParty: 2, posX: 230, posY: 60, width: 110, height: 90 },
	{ name: "T3", minParty: 1, maxParty: 2, posX: 400, posY: 60, width: 110, height: 90 },
	{ name: "T4", minParty: 1, maxParty: 4, posX: 60, posY: 230, width: 130, height: 130, earlyMinParty: 2 },
	{ name: "T5", minParty: 1, maxParty: 4, posX: 260, posY: 230, width: 130, height: 130, earlyMinParty: 2 },
	{ name: "T6", minParty: 1, maxParty: 4, posX: 460, posY: 230, width: 130, height: 130, earlyMinParty: 2 },
	{ name: "T7", minParty: 1, maxParty: 4, posX: 660, posY: 230, width: 130, height: 130, earlyMinParty: 2 },
	{ name: "T8", minParty: 3, maxParty: 6, posX: 60, posY: 440, width: 210, height: 130, priority: 110 },
	{ name: "T9", minParty: 3, maxParty: 6, posX: 340, posY: 440, width: 210, height: 130, priority: 110 },
	{
		name: "C",
		minParty: 1,
		maxParty: 7,
		posX: 640,
		posY: 60,
		width: 440,
		height: 70,
		seatTypeId: seatTypeIds.counter,
		isShared: true,
		shape: "counter",
		priority: 300,
	},
	...["G1", "G2"].map((name, i) => ({
		name,
		minParty: 1,
		maxParty: 4,
		posX: 900,
		posY: 230 + i * 210,
		width: 130,
		height: 130,
		seatTypeId: seatTypeIds.terrace,
		shape: "round" as const,
		priority: 200,
	})),
	{
		name: "個室A",
		minParty: 4,
		maxParty: 10,
		posX: 80,
		posY: 80,
		width: 360,
		height: 200,
		seatTypeId: seatTypeIds.room,
		areaId: areaIds.room,
		priority: 400,
	},
	{
		name: "個室B",
		minParty: 2,
		maxParty: 6,
		posX: 540,
		posY: 80,
		width: 260,
		height: 200,
		seatTypeId: seatTypeIds.room,
		areaId: areaIds.room,
		priority: 400,
	},
];
const demoTables: readonly LedgerTable[] = tableInputs.map((input, sortOrder) => ({
	id: demoId(`table:${input.name}`),
	areaId: areaIds.hall,
	seatTypeId: seatTypeIds.table,
	earlyMinParty: null,
	priority: 100,
	isShared: false,
	isWebSellable: true,
	isActive: true,
	rotation: 0,
	shape: "rect",
	sortOrder,
	...input,
}));
const tableId = (name: string) => demoId(`table:${name}`);

const periodIds = { lunch: demoId("period:lunch"), dinner: demoId("period:dinner") };
const courseOf = (name: string, extra: Partial<LedgerCourse>): LedgerCourse => ({
	id: demoId(`course:${name}`),
	name,
	priceAmount: null,
	priceCurrency: "JPY",
	priceUnit: "person",
	durationMinutes: null,
	minParty: 1,
	maxParty: 20,
	leadMinutes: 0,
	cutoffDays: null,
	cutoffMinute: null,
	dailyLimit: null,
	daysOfWeek: [],
	availableFrom: null,
	availableUntil: null,
	servicePeriodIds: [],
	seatTypeIds: [],
	isWebVisible: true,
	isActive: true,
	sortOrder: 0,
	...extra,
});
const demoCourses: readonly LedgerCourse[] = [
	courseOf("季節のおまかせコース", { priceAmount: 6000, durationMinutes: 120, servicePeriodIds: [periodIds.dinner] }),
	courseOf("飲み放題つき宴会コース", {
		priceAmount: 5500,
		durationMinutes: 150,
		minParty: 4,
		cutoffDays: 1,
		cutoffMinute: 21 * 60,
		servicePeriodIds: [periodIds.dinner],
		sortOrder: 1,
	}),
	courseOf("記念日コース（デザートプレートつき）", {
		priceAmount: 8000,
		durationMinutes: 150,
		minParty: 2,
		maxParty: 6,
		dailyLimit: 12,
		cutoffDays: 1,
		servicePeriodIds: [periodIds.dinner],
		sortOrder: 2,
	}),
	courseOf("お昼のコース", {
		priceAmount: 2800,
		durationMinutes: 90,
		servicePeriodIds: [periodIds.lunch],
		sortOrder: 3,
	}),
];
const [seasonal, banquet, anniversary, lunchCourse] = demoCourses;

const STORE_ID = demoId("store");
/** 練習用の店のスタッフ。担当の卓と «だれが受けたか» に出る */
export const DEMO_STAFF = ["田中", "高橋", "小林"].map((name) => ({ id: demoId(`staff:${name}`), name }));

/** 予約の無い、設定だけの店 */
export function emptyDemoStore(options: Pick<DemoOptions, "serviceDate" | "timeZone">): LedgerState {
	return buildLedgerState({
		storeId: STORE_ID,
		serviceDate: options.serviceDate,
		timeZone: options.timeZone ?? "Asia/Tokyo",
		isHoliday: japaneseHolidayName(options.serviceDate) !== null,
		seq: 0,
		settings,
		periods: [
			{
				id: periodIds.lunch,
				name: "ランチ",
				daysOfWeek: [0, 1, 2, 3, 4, 5, 6],
				startMinute: 11 * 60 + 30,
				endMinute: 15 * 60,
				lastEntryMinute: 14 * 60,
				isWebOpen: true,
			},
			{
				id: periodIds.dinner,
				name: "ディナー",
				daysOfWeek: [0, 1, 2, 3, 4, 5, 6],
				startMinute: 17 * 60,
				endMinute: 23 * 60 + 30,
				lastEntryMinute: 21 * 60 + 30,
				isWebOpen: true,
			},
		],
		overrides: [],
		durationRules: [
			{ minParty: 1, maxParty: 20, servicePeriodId: periodIds.lunch, durationMinutes: 75, shortMinutes: 60 },
			{ minParty: 1, maxParty: 2, servicePeriodId: null, durationMinutes: 105, shortMinutes: 75 },
			{ minParty: 3, maxParty: 20, servicePeriodId: null, durationMinutes: 120, shortMinutes: 90 },
		],
		areas: [
			{ id: areaIds.hall, name: "ホール", width: 1200, height: 800, sortOrder: 0 },
			{ id: areaIds.room, name: "個室", width: 1000, height: 400, sortOrder: 1 },
		],
		seatTypes: [
			{ id: seatTypeIds.table, name: "テーブル", kind: "table", isWebVisible: true, isSmoking: false, sortOrder: 0 },
			{
				id: seatTypeIds.counter,
				name: "カウンター",
				kind: "counter",
				isWebVisible: true,
				isSmoking: false,
				sortOrder: 1,
			},
			{ id: seatTypeIds.room, name: "個室", kind: "private_room", isWebVisible: true, isSmoking: false, sortOrder: 2 },
			{ id: seatTypeIds.terrace, name: "テラス", kind: "terrace", isWebVisible: true, isSmoking: false, sortOrder: 3 },
		],
		tables: demoTables,
		groups: [
			{
				id: demoId("group:T4+T5"),
				name: "T4+T5",
				tableIds: [tableId("T4"), tableId("T5")],
				minParty: 5,
				maxParty: 8,
				priority: 500,
			},
			{
				id: demoId("group:T6+T7"),
				name: "T6+T7",
				tableIds: [tableId("T6"), tableId("T7")],
				minParty: 5,
				maxParty: 8,
				priority: 500,
			},
		],
		courses: demoCourses,
		reservations: [],
		seats: [],
		courseLines: [],
		blocks: [],
		waitlist: [],
		sections: [],
		inbox: [],
		day: null,
	});
}

const FAMILY_NAMES =
	"佐藤 鈴木 伊藤 渡辺 山本 中村 加藤 吉田 山田 佐々木 山口 松本 井上 木村 林 斎藤 清水 山崎 森 池田 橋本 阿部 石川 山下 中島 石井 小川 前田 岡田 長谷川 藤田 後藤 近藤 村上 遠藤 青木 坂本".split(
		" ",
	);
const GIVEN_NAMES = "陽子 健一 美咲 大輔 直樹 彩香 翔太 由美 拓也 恵子 蓮 さくら 浩二 真由美 亮".split(" ");

/** 1 組の客の希望と、来店の日に起きること */
export type DemoWish = {
	minute: number;
	partySize: number;
	source: ReservationSource;
	details?: Partial<ReservationDetails>;
	childCount?: number;
	course?: LedgerCourse;
	seatTypeId?: string;
	/** 来店しない・遅れている */
	fate?: "late" | "no_show" | "cancelled";
	daysBefore?: number;
};

const at = (hour: number, minute = 0) => hour * 60 + minute;
/** 画面が崩れやすい・見落とすと困る予約。毎回かならず入れる */
const FEATURED: readonly DemoWish[] = [
	{
		minute: at(18),
		partySize: 8,
		source: "phone",
		course: banquet,
		seatTypeId: seatTypeIds.room,
		daysBefore: 21,
		details: {
			guestName: "みなと商事株式会社 第二営業部 忘年会幹事 長谷川",
			staffNote: "領収書は 2 枚に分ける。乾杯のあとに料理を出す",
			tags: ["団体", "領収書"],
		},
	},
	{
		minute: at(19),
		partySize: 2,
		source: "store_page",
		course: anniversary,
		daysBefore: 12,
		details: {
			guestName: "森 さくら",
			occasion: "誕生日",
			guestRequest: "デザートプレートに «お誕生日おめでとう» と入れてください",
			tags: ["誕生日"],
		},
	},
	{
		minute: at(18, 30),
		partySize: 4,
		source: "store_page",
		course: seasonal,
		childCount: 2,
		daysBefore: 5,
		details: {
			guestName: "清水 由美",
			allergies: ["えび", "かに"],
			guestRequest: "子ども椅子を 2 つお願いします",
			tags: ["子ども椅子"],
		},
	},
	{
		minute: at(19, 30),
		partySize: 3,
		source: "store_page",
		daysBefore: 9,
		details: {
			guestName: "Emily Carter-Montgomery",
			guestLanguage: "en",
			allergies: ["ナッツ"],
			guestRequest: "One of us uses a wheelchair. Is there step-free access?",
			tags: ["車いす"],
		},
	},
	{
		minute: at(20),
		partySize: 2,
		source: "store_page",
		daysBefore: 3,
		details: { guestName: "María Fernanda González Rodríguez", guestLanguage: "es" },
	},
	{
		minute: at(12),
		partySize: 2,
		source: "store_page",
		daysBefore: 4,
		details: { guestName: "王 芳", guestLanguage: "zh-TW", allergies: ["そば"] },
	},
	{
		minute: at(18, 45),
		partySize: 2,
		source: "phone",
		daysBefore: 22,
		fate: "late",
		details: { guestName: "後藤 亮" },
	},
	{
		minute: at(18, 30),
		partySize: 2,
		source: "phone",
		daysBefore: 23,
		fate: "late",
		details: { guestName: "青木 蓮", lateMinutes: 30, staffNote: "電車の遅れ。30 分ほど遅れるとお電話あり" },
	},
	{
		minute: at(12, 30),
		partySize: 2,
		source: "phone",
		daysBefore: 6,
		fate: "no_show",
		details: { guestName: "坂本 浩二" },
	},
	{
		minute: at(19),
		partySize: 4,
		source: "store_page",
		daysBefore: 8,
		fate: "cancelled",
		details: { guestName: "藤田 直樹" },
	},
];

/** 時刻ごとの混み方（重み）。昼は 12 時台、夜は 19 時前後に寄る */
const LUNCH: readonly [number, number][] = [
	[at(11, 30), 3],
	[at(12), 5],
	[at(12, 30), 3],
	[at(13), 2],
	[at(13, 30), 1],
];
const DINNER: readonly [number, number][] = [
	[at(17), 1],
	[at(17, 30), 2],
	[at(18), 4],
	[at(18, 30), 5],
	[at(19), 6],
	[at(19, 30), 5],
	[at(20), 4],
	[at(20, 30), 2],
	[at(21), 2],
];
const PARTIES: readonly [number, number][] = [
	[1, 1],
	[2, 10],
	[3, 4],
	[4, 5],
	[5, 1],
	[6, 1],
];
const SOURCES: readonly [ReservationSource, number][] = [
	["phone", 6],
	["store_page", 6],
	["site_controller", 5],
	["ai_voice", 2],
	["ai_chat", 1],
];
const CHANNEL_OF: Partial<Record<ReservationSource, { channel: BookingChannel; actor: LedgerActor }>> = {
	store_page: { channel: "web", actor: { kind: "guest", id: null, name: null } },
	store_site: { channel: "web", actor: { kind: "guest", id: null, name: null } },
	site_controller: { channel: "media", actor: { kind: "media", id: null, name: null } },
	ai_voice: { channel: "ai", actor: { kind: "voice_ai", id: null, name: null } },
	ai_chat: { channel: "ai", actor: { kind: "guest_ai", id: null, name: null } },
};

/** 店の形と、客の入り方。形や大きさの違う店を、同じ作り方で作るときに渡す */
export type DemoShop = {
	/** 予約の無い、設定だけの店 */
	empty: (options: Pick<DemoOptions, "serviceDate" | "timeZone">) => LedgerState;
	staff: readonly { id: string; name: string }[];
	/** 予約などの ID を名前から作る。省くと demoId（1 日ぶんには足りるが、何千件も作ると重なることがある） */
	idOf?: (name: string) => string;
	/** その日に必ず入れる予約 */
	featured: (serviceDate: string) => readonly DemoWish[];
	/** 成り行きで入る予約の組数。週末と祝日は多い */
	groupCount: (serviceDate: string, isWeekend: boolean) => number;
	/** 成り行きの客。省くと名前だけの架空の客 */
	guest?: (serviceDate: string, random: () => number) => Partial<ReservationDetails>;
	/** 成り行きの予約が、どこから入るか（重み）。省くと、店舗のサイトを除く 5 つ */
	sources?: readonly (readonly [ReservationSource, number])[];
	/** 昼に来る割合（0〜1） */
	lunchShare: number;
	/** 1 人あたりの会計の目安（円） */
	spend: { lunch: number; dinner: number };
	usualCourse: { lunch?: LedgerCourse; dinner?: LedgerCourse };
	counterSeatTypeId?: string;
	/** ウォークインのお客様が来る時刻（分）。日によって変えるなら関数で渡す */
	walkIns: readonly number[] | ((serviceDate: string) => readonly number[]);
	/** ウォークインの 1 人あたりの会計の目安（円）。省くと、全員 2,400 円 */
	walkInSpend?: number;
	/** スタッフの並びのとおりに、担当の卓 */
	sections: readonly (readonly string[])[];
	/** その日は使わない卓と時間 */
	block?: { tableId: string; startMinute: number; endMinute: number; reason: string };
	waiting: readonly {
		kind: "cancellation" | "walk_in";
		minute: number;
		partySize: number;
		guestName: string;
		guestLanguage?: string;
		/** 希望の時刻の幅（分） */
		desired?: readonly [number, number];
	}[];
};
/** 練習用の店舗の形と客の入り方。卓やコースを変えた店舗で使うときは、`empty` と ID を差し替える */
export const practiceShop: DemoShop = {
	empty: emptyDemoStore,
	staff: DEMO_STAFF,
	featured: () => FEATURED,
	groupCount: (_date, isWeekend) => (isWeekend ? 34 : 28),
	lunchShare: 0.33,
	spend: { lunch: 1500, dinner: 5000 },
	usualCourse: { lunch: lunchCourse, dinner: seasonal },
	counterSeatTypeId: seatTypeIds.counter,
	walkIns: [at(12, 10), at(13, 5), at(17, 40), at(18, 20), at(20, 45)],
	sections: [demoTables.slice(0, 7), demoTables.slice(7)].map((mine) => mine.map((table) => table.id)),
	block: { tableId: tableId("G2"), startMinute: at(16), endMinute: at(18), reason: "テラスの片付け" },
	waiting: [
		{ kind: "cancellation", minute: at(15), partySize: 4, guestName: "村上 恵子", desired: [at(19), at(20)] },
		{ kind: "walk_in", minute: at(18, 55), partySize: 2, guestName: "遠藤" },
		{ kind: "walk_in", minute: at(19, 2), partySize: 3, guestName: "James", guestLanguage: "en" },
	],
};

export function createDemoLedger(options: DemoOptions): LedgerState {
	const { serviceDate, seed = 1, shop = practiceShop, hasLooseEnds = true } = options;
	const store = shop.empty(options);
	const instant = (minute: number) => toInstant(serviceDate, minute, store.timeZone).getTime();
	const nowMs = options.nowMs ?? instant(at(19, 10));
	const key = `${seed}:${serviceDate}`;
	const { idOf = demoId } = shop;
	const random = randomOf(hashOf(key));
	const pick = <T>(items: readonly (readonly [T, number])[]): T => {
		let rest = random() * items.reduce((sum, [, weight]) => sum + weight, 0);
		for (const [item, weight] of items) if ((rest -= weight) < 0) return item;
		return items[items.length - 1][0];
	};
	const oneOf = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)];

	let sequence = 0;
	const newId = () => idOf(`${key}:row:${++sequence}`);
	const context = (ms: number, extra: Partial<LedgerContext> = {}): LedgerContext => ({
		nowMs: ms,
		channel: "staff",
		actor: { kind: "staff", ...shop.staff[Math.floor(ms / 1000) % shop.staff.length] },
		batchId: newId(),
		newId,
		...extra,
	});

	const isWeekend = [0, 5, 6].includes(dayOfWeek(serviceDate)) || store.isHoliday;
	const featured = shop.featured(serviceDate);
	const wishes: DemoWish[] = [...featured];
	const names = new Set(featured.map((wish) => wish.details?.guestName));
	const nextName = () => {
		let name = "";
		do name = `${oneOf(FAMILY_NAMES)} ${oneOf(GIVEN_NAMES)}`;
		while (names.has(name));
		names.add(name);
		return name;
	};
	for (let i = shop.groupCount(serviceDate, isWeekend); i > 0; i--) {
		const isLunch = random() < shop.lunchShare;
		const partySize = pick(PARTIES);
		const source = pick(shop.sources ?? SOURCES);
		const course = random() < 0.35 ? shop.usualCourse[isLunch ? "lunch" : "dinner"] : undefined;
		wishes.push({
			minute: pick(isLunch ? LUNCH : DINNER),
			partySize,
			source,
			course,
			seatTypeId: random() < 0.08 ? shop.counterSeatTypeId : undefined,
			details: shop.guest?.(serviceDate, random) ?? {
				guestName: nextName(),
				tags: random() < 0.15 ? ["常連"] : [],
			},
			fate: random() < 0.04 ? "cancelled" : undefined,
		});
	}

	type Step = { ms: number; run: () => void };
	const steps: Step[] = [];
	let state = store;
	/** 実行の途中で、あとの時刻にすることを足す */
	const later = (step: Step) => {
		const index = steps.findIndex((item) => item.ms > step.ms);
		steps.splice(index < 0 ? steps.length : index, 0, step);
	};
	const apply = (command: LedgerCommand, ctx: LedgerContext): boolean => {
		const result = decide(state, command, ctx);
		if (result.ok) {
			state = result.state;
			options.onChange?.(result.events);
		}
		return result.ok;
	};

	wishes.forEach((wish, index) => {
		const id = idOf(`${key}:reservation:${index}`);
		const startMs = instant(wish.minute);
		const daysBefore = wish.daysBefore ?? Math.ceil(random() ** 2 * 20);
		const bookedMs = Math.min(
			startMs - daysBefore * DAY + Math.floor(random() * 6 * 60) * MINUTE,
			startMs - 5 * 60 * MINUTE,
		);
		const door = CHANNEL_OF[wish.source];
		const courses: CourseOrder[] = wish.course ? [{ courseId: wish.course.id, quantity: wish.partySize }] : [];
		const phoneNumber = `+8190000${String(10000 + index).slice(-5)}`;
		const jitter = Math.floor(random() * 12) - 5;
		const stay = 0.72 + random() * 0.24;
		const spend = shop.spend[wish.minute < at(16) ? "lunch" : "dinner"];
		const bill = Math.round((wish.partySize * spend * (0.8 + random() * 0.6)) / 10) * 10;
		const { tags, staffNote, lateMinutes, ...said } = wish.details ?? {};
		const noted = { tags, staffNote, lateMinutes };
		const create = (ms: number): LedgerCommand => ({
			type: "reservation.create",
			id,
			code: String(100000 + ((index * 9973 + (hashOf(id) % 9000)) % 900000)),
			source: wish.source,
			startMs: ms,
			partySize: wish.partySize,
			childCount: wish.childCount,
			courses,
			seatTypeId: wish.seatTypeId ?? null,
			details: {
				guestPhoneE164: phoneNumber,
				guestEmail: wish.source === "store_page" ? `guest${index}@example.com` : null,
				takenByStaffId: door ? null : oneOf(shop.staff).id,
				...said,
			},
			sourceMedia: wish.source === "site_controller" ? "グルメサイト" : null,
			externalId: wish.source === "site_controller" ? `demo-${index}` : null,
		});
		steps.push({
			ms: bookedMs,
			run: () => {
				const ctx = context(bookedMs, door);
				// サイトは空きの無い時刻を売らない（台帳は、届いたものを断らずに未配置で受ける）
				const isSoldOut =
					wish.source === "site_controller" &&
					!judgePlacement(state, startMs, {
						nowMs: bookedMs,
						channel: "web",
						partySize: wish.partySize,
						courses,
						seatTypeId: wish.seatTypeId ?? null,
					}).isAvailable;
				if (isSoldOut || !apply(create(startMs), ctx)) {
					// 希望の時刻が埋まっていた客は、いちばん近い空きの時刻で取る
					const { slots } = slotsOf(state, {
						nowMs: bookedMs,
						channel: ctx.channel === "media" ? "web" : ctx.channel,
						partySize: wish.partySize,
						seatTypeId: wish.seatTypeId ?? null,
						courses,
					});
					const near = nearestAvailable(slots, wish.minute, 1)[0];
					if (!near || Math.abs(near.startMs - startMs) > 90 * MINUTE || !apply(create(near.startMs), ctx)) return;
				}
				// 印や店のメモは、客ではなく店の人が付ける
				if (tags?.length || staffNote || lateMinutes) {
					apply({ type: "reservation.update", id, changes: noted }, context(bookedMs + 10 * MINUTE));
				}
				if (!door || nowMs - bookedMs < DAY) return;
				// 前の日までに届いた知らせは、もう店の人が片付けている
				for (const item of Object.values(state.inbox)) {
					if (item.reservationId === id && item.status === "open") {
						apply({ type: "inbox.resolve", id: item.id }, context(bookedMs + 20 * MINUTE));
					}
				}
			},
		});
		/** 取れた時刻から何分後に何をしたか */
		const act = (
			minutes: number,
			command: Omit<Extract<LedgerCommand, { type: "reservation.action" }>, "type" | "id">,
		) => {
			const ms = startMs + minutes * MINUTE;
			steps.push({
				ms,
				run: () => {
					const r = state.reservations[id];
					if (!r) return;
					const actual = r.startMs + minutes * MINUTE;
					const work = () => void apply({ type: "reservation.action", id, ...command }, context(actual));
					if (actual > ms) later({ ms: actual, run: work });
					else work();
				},
			});
		};
		if (wish.fate === "cancelled") {
			act(-26 * 60, { action: "cancel", cancelledBy: "guest", cancelReason: "都合がつかなくなった" });
		} else if (wish.fate === "no_show") act(40, { action: "no_show" });
		else {
			const seated = wish.fate === "late" ? 35 : jitter;
			const minutes = Math.round((wish.course?.durationMinutes ?? (wish.minute < at(16) ? 75 : 110)) * stay);
			act(seated, { action: "seat", onConflict: "force" });
			act(seated + minutes - 6, { action: "pay", billAmount: bill });
			act(seated + minutes, { action: "leave" });
		}
	});

	// 飛び込みの客
	const walkIns = typeof shop.walkIns === "function" ? shop.walkIns(serviceDate) : shop.walkIns;
	for (const [index, minute] of walkIns.entries()) {
		const ms = instant(minute);
		const id = idOf(`${key}:walk-in:${index}`);
		const partySize = 1 + Math.floor(random() * 3);
		const walkIn = { type: "walk_in.seat", id, code: String(900000 + index), partySize } as const;
		steps.push({ ms, run: () => void apply(walkIn, context(ms)) });
		const leftMs = ms + (minute < at(16) ? 55 : 85) * MINUTE;
		const each = shop.walkInSpend ? Math.round((shop.walkInSpend * (0.8 + random() * 0.6)) / 10) * 10 : 2400;
		const leave = { type: "reservation.action", id, action: "leave", billAmount: partySize * each } as const;
		steps.push({ ms: leftMs, run: () => void apply(leave, context(leftMs)) });
	}

	steps.push({
		ms: instant(at(10)),
		run: () =>
			shop.sections.forEach((tableIds, index) => {
				const command = {
					type: "section.set",
					id: idOf(`${key}:section:${index}`),
					staffId: shop.staff[index].id,
					servicePeriodId: null,
					tableIds,
				} as const;
				apply(command, context(instant(at(10))));
			}),
	});
	const { block } = shop;
	if (block) {
		// 予約を取り始める前から、その時間は使わないと決めてある
		const ms = instant(at(10)) - 60 * DAY;
		const span = { startMs: instant(block.startMinute), endMs: instant(block.endMinute) };
		const blocks = [{ id: idOf(`${key}:block`), tableId: block.tableId, ...span }];
		steps.push({
			ms,
			run: () => void apply({ type: "block.add", blocks, reason: block.reason }, context(ms)),
		});
	}

	// キャンセル待ちと、店頭の順番待ち
	shop.waiting.forEach((entry, index) =>
		steps.push({
			ms: instant(entry.minute),
			run: () => {
				const command: LedgerCommand = {
					type: "waitlist.add",
					entry: {
						id: idOf(`${key}:waitlist:${index}`),
						kind: entry.kind,
						partySize: entry.partySize,
						guestName: entry.guestName,
						desiredFromMs: entry.desired ? instant(entry.desired[0]) : null,
						desiredToMs: entry.desired ? instant(entry.desired[1]) : null,
						guestLanguage: entry.guestLanguage ?? "ja",
					},
				};
				apply(command, context(instant(entry.minute)));
			},
		}),
	);

	steps.sort((a, b) => a.ms - b.ms);
	// 実行の途中で steps が増えるので、番号で進む
	for (let i = 0; i < steps.length && steps[i].ms <= nowMs; i++) steps[i].run();

	if (hasLooseEnds) {
		addUnassigned();
		addHold();
	}
	// 予定を過ぎても帰っていない組の帯を延ばす
	for (const { command } of dueCommands(state, nowMs)) {
		if (command.type === "reservation.extend") apply(command, context(nowMs));
	}
	return state;

	/** 卓の決まっていない予約を、これから来る中に 1 組残す */
	function addUnassigned(): void {
		if (reservationsOfDay(state).some((r) => r.isUnassigned)) return;
		const candidates = reservationsOfDay(state).filter(
			(r) => r.status === "confirmed" && r.startMs > nowMs + 30 * MINUTE && r.lockKind === "none",
		);
		const found = candidates.find((r) => r.source === "site_controller") ?? candidates[0];
		if (found) apply({ type: "seating.unassign", reservationId: found.id }, context(nowMs - 10 * MINUTE));
	}

	/** いま予約ページで入力している途中の客 */
	function addHold(): void {
		const heldMs = nowMs - 2 * MINUTE;
		const web: { channel: BookingChannel; actor: LedgerActor } = CHANNEL_OF.store_page!;
		for (const partySize of [2, 1, 4]) {
			const { slots } = slotsOf(state, { nowMs: heldMs, channel: "web", partySize });
			const [slot] = nearestAvailable(slots, at(20, 30), 1);
			if (!slot) continue;
			const command: LedgerCommand = {
				type: "reservation.create",
				id: idOf(`${key}:hold`),
				code: "990001",
				source: "store_page",
				startMs: slot.startMs,
				partySize,
				hold: true,
			};
			apply(command, context(heldMs, web));
			return;
		}
	}
}

/** 前後の日もまとめて作る（練習用の店は、日付を動かしても予約が入っている） */
export function createDemoDays(
	options: DemoOptions & { nowMs: number },
	fromDay: number,
	toDay: number,
): LedgerState[] {
	const days: LedgerState[] = [];
	for (let offset = fromDay; offset <= toDay; offset++) {
		days.push(createDemoLedger({ ...options, serviceDate: addDays(options.serviceDate, offset) }));
	}
	return days;
}
