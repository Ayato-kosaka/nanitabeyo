import type {
	CourseLine,
	InboxItem,
	LedgerCourse,
	LedgerSettings,
	LedgerState,
	LedgerTable,
	Reservation,
	ReservationSource,
	SeatAssignment,
} from "@shared/domain/ledger/types";
import type { ReservationStatus } from "@shared/domain/reservationStatus";
import { dayOfWeek, toInstant } from "@shared/domain/serviceDate";

/**
 * #2197 お試しモードの店と予約。架空の店・架空の人で、電話番号は割り当ての無い番号（090-0000-xxxx）。
 *
 * 【設計】日付から決まる（同じ日は何度開いても同じ予約）。きれいに揃えた見本にせず、長い会社名・
 * 外国の名前・名前の無い予約・遅れ・無断・卓が決まっていない予約を混ぜる。揃った見本で作った画面は、
 * 本物の店で崩れる。
 */
export const DEMO_TIME_ZONE = "Asia/Tokyo";
export const DEMO_DAY_END_HOUR = 29;
/** お試しの «いま»。いつ開いても、混みはじめの時刻から始まる */
export const DEMO_START_MINUTE = 18 * 60 + 50;

export type DemoSize = "standard" | "large";
const MINUTE = 60_000;

const SEAT_TYPES = [
	{ id: "st-table", name: "テーブル", kind: "table", isWebVisible: true, isSmoking: false, sortOrder: 1 },
	{ id: "st-counter", name: "カウンター", kind: "counter", isWebVisible: true, isSmoking: false, sortOrder: 2 },
	{ id: "st-room", name: "個室", kind: "private_room", isWebVisible: true, isSmoking: false, sortOrder: 3 },
	{ id: "st-terrace", name: "テラス", kind: "terrace", isWebVisible: false, isSmoking: true, sortOrder: 4 },
] as const;
const AREAS = [
	{ id: "a-1", name: "1 階", width: 1000, height: 640, sortOrder: 1 },
	{ id: "a-2", name: "2 階", width: 1000, height: 640, sortOrder: 2 },
];

type TableSeed = [
	name: string,
	min: number,
	max: number,
	type: string,
	area: string,
	x: number,
	y: number,
	w: number,
	h: number,
];
const STANDARD_TABLES: TableSeed[] = [
	["C1", 1, 2, "st-counter", "a-1", 60, 60, 110, 70],
	["C2", 1, 2, "st-counter", "a-1", 180, 60, 110, 70],
	["C3", 1, 2, "st-counter", "a-1", 300, 60, 110, 70],
	["C4", 1, 2, "st-counter", "a-1", 420, 60, 110, 70],
	["T1", 1, 4, "st-table", "a-1", 60, 220, 120, 100],
	["T2", 1, 4, "st-table", "a-1", 200, 220, 120, 100],
	["T3", 2, 4, "st-table", "a-1", 380, 220, 120, 100],
	["T4", 2, 4, "st-table", "a-1", 520, 220, 120, 100],
	["T5", 2, 4, "st-table", "a-1", 60, 400, 120, 100],
	["T6", 2, 4, "st-table", "a-1", 200, 400, 120, 100],
	["T7", 3, 6, "st-table", "a-1", 380, 400, 260, 100],
	["テラス 1", 1, 4, "st-terrace", "a-1", 760, 220, 120, 100],
	["テラス 2", 1, 4, "st-terrace", "a-1", 760, 400, 120, 100],
	["T11", 2, 4, "st-table", "a-2", 60, 60, 120, 100],
	["T12", 2, 4, "st-table", "a-2", 200, 60, 120, 100],
	["T13", 3, 6, "st-table", "a-2", 380, 60, 200, 100],
	["個室 梅", 4, 8, "st-room", "a-2", 60, 260, 260, 180],
	["個室 松", 6, 14, "st-room", "a-2", 380, 260, 380, 180],
];

function tableOf(seed: TableSeed, index: number): LedgerTable {
	const [name, minParty, maxParty, seatTypeId, areaId, posX, posY, width, height] = seed;
	return {
		id: `t-${name.replace(/\s/g, "")}`,
		areaId,
		seatTypeId,
		name,
		minParty,
		maxParty,
		earlyMinParty: null,
		priority: index,
		isShared: false,
		isWebSellable: seatTypeId !== "st-terrace",
		isActive: true,
		posX,
		posY,
		width,
		height,
		rotation: 0,
		shape: seatTypeId === "st-counter" ? "counter" : "rect",
		sortOrder: index,
	};
}

function largeTables(): TableSeed[] {
	return Array.from({ length: 100 }, (_, index) => {
		const isCounter = index < 20;
		const isRoom = index >= 90;
		const max = isCounter ? 2 : isRoom ? 12 : index % 5 === 0 ? 6 : 4;
		const type = isCounter ? "st-counter" : isRoom ? "st-room" : "st-table";
		const name = isCounter ? `C${index + 1}` : isRoom ? `個室 ${index - 89}` : `T${index - 19}`;
		const area = index < 60 ? "a-1" : "a-2";
		return [
			name,
			isRoom ? 5 : 1,
			max,
			type,
			area,
			40 + (index % 10) * 95,
			40 + Math.floor((index % 60) / 10) * 95,
			80,
			70,
		];
	});
}

const COURSES: Record<string, LedgerCourse> = Object.fromEntries(
	(
		[
			["co-season", "季節の炭火コース", 120, 2, 20],
			["co-party", "宴会コース 飲み放題つき", 150, 6, 40],
			["co-kids", "お子さまの御膳", null, 1, 6],
		] as const
	).map(([id, name, durationMinutes, minParty, maxParty], index) => [
		id,
		{
			id,
			name,
			// 料金は店が決めるまで空。見本の数字を置くと本物と取り違える
			priceAmount: null,
			priceCurrency: "JPY",
			priceUnit: "person",
			durationMinutes,
			minParty,
			maxParty,
			leadMinutes: 180,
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
			sortOrder: index,
		},
	]),
);

const SETTINGS: LedgerSettings = {
	slotMinutes: 15,
	turnoverMinutes: 0,
	dayEndHour: DEMO_DAY_END_HOUR,
	defaultDurationMinutes: 120,
	webEnabled: true,
	webPausedUntilMs: null,
	webConfirmMode: "instant",
	webMinParty: 1,
	webMaxParty: 8,
	webLeadMinutes: 60,
	webMaxDaysAhead: 60,
	webChangeDeadlineMinutes: 1440,
	holdMinutes: 10,
	arrivalMaxGroups: null,
	arrivalMaxCovers: null,
	concurrentMaxCovers: null,
	earlyMinPartyDays: null,
	holidayRule: "as_weekday",
	offlineWebGuard: "keep_last",
	offlineMinFreeTables: 1,
	autoAssignEnabled: true,
	freezeMode: "manual_confirm",
	freezeMinutesBeforeOpen: 60,
	lockMinutesBeforeStart: 60,
	overrunStepMinutes: 15,
	autoLeaveMinutesAfterPaid: null,
	requestExpireHours: 24,
	waitlistOfferMinutes: 10,
	lateAlertMinutes: 15,
};

/** [名前, 言語]。長い名前・会社・外国の名前・名前なしを混ぜる */
const GUESTS: readonly (readonly [string | null, string])[] = [
	["大和田", "ja"],
	["五十嵐 千恵子", "ja"],
	["Marcus Lindqvist", "en"],
	["小鳥遊", "ja"],
	["Alexandra Papadopoulou", "en"],
	["宮本 健", "ja"],
	[null, "ja"],
	["早乙女 さくら", "ja"],
	["김서연", "ko"],
	["古賀", "ja"],
	["クリストファー・ウィリアムソン", "ja"],
	["野々村", "ja"],
	["浅見 ご夫妻", "ja"],
	["梶原", "ja"],
	["Sofia R.", "en"],
	["榎本 久美", "ja"],
	["二階堂 真琴", "ja"],
	["綾小路", "ja"],
	["浜辺 光", "ja"],
	["能登 由紀夫", "ja"],
	["柏木", "ja"],
	["林 怡君", "zh-TW"],
	["東条 ゆかり", "ja"],
	["海野歯科医院", "ja"],
	["瀬尾", "ja"],
	["Tom & Priya", "en"],
	["喜多川 蓮", "ja"],
	["石動", "ja"],
	["乾 真由美", "ja"],
	["水無瀬", "ja"],
	["鷲尾 大地", "ja"],
	["李 建宏", "zh-CN"],
	["越智 晴香", "ja"],
	["粟野", "ja"],
	["Fernández-Castillo", "en"],
	["堂本 一世", "ja"],
	["須磨 理央", "ja"],
	["吉良", "ja"],
	["稲垣設計 若林", "ja"],
	["和久井 透", "ja"],
];
/** 大きな店では上の名前だけだと同じ人が何度も並ぶので、姓と名を組み合わせて足す */
const FAMILY_NAMES = [
	"朝比奈",
	"磯村",
	"卯月",
	"江連",
	"小田切",
	"神楽",
	"桐生",
	"久我",
	"剣持",
	"駒井",
	"桜庭",
	"志村",
	"杉浦",
	"関谷",
	"曽我",
	"滝沢",
	"千種",
	"塚本",
	"寺島",
	"鳥羽",
];
const GIVEN_NAMES = ["", "", " 葵", " 樹", " 詩織", " 恵一", " 翔子", " 拓海", " 直美", " 文彦", " 美緒", " 律"];

const SOURCES: readonly ReservationSource[] = [
	"phone",
	"store_page",
	"site_controller",
	"phone",
	"site_controller",
	"store_page",
	"ai_voice",
	"phone",
	"store_site",
	"site_controller",
];

/** 日付から決まる乱数。Math.random を使うと、開くたびに違う店になる */
function randomFrom(text: string): () => number {
	let seed = 2166136261;
	for (const char of text) seed = Math.imul(seed ^ char.charCodeAt(0), 16777619);
	return () => {
		seed = (seed + 0x6d2b79f5) | 0;
		let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

/** 同じ名前が続けて出ないように、山札から 1 枚ずつ引く。使い切ったら組み合わせた名前にする */
function guestDeck(random: () => number, used: readonly (string | null)[]): () => (typeof GUESTS)[number] {
	const pick = (from: readonly string[]) => from[Math.floor(random() * from.length)]!;
	const deck = GUESTS.filter(([name]) => name === null || !used.includes(name));
	return () =>
		deck.length > 0
			? deck.splice(Math.floor(random() * deck.length), 1)[0]!
			: random() < 0.04
				? [null, "ja"]
				: [`${pick(FAMILY_NAMES)}${pick(GIVEN_NAMES)}`, "ja"];
}

type Draft = {
	tableIds: string[];
	minute: number;
	duration: number;
	party: number;
} & Partial<
	Pick<
		Reservation,
		| "status"
		| "guestName"
		| "allergies"
		| "occasion"
		| "staffNote"
		| "source"
		| "lateMinutes"
		| "childCount"
		| "guestRequest"
		| "tags"
	>
> & {
		courseId?: string;
		isLocked?: boolean;
	};

/** 今日の、手を打つ所がある予約。ほかは空いた卓に自動で埋める */
const TODAY_SPECIALS: Draft[] = [
	{
		tableIds: ["t-T1"],
		minute: 1110,
		duration: 120,
		party: 3,
		guestName: "西園寺 千景",
		occasion: "誕生日",
		staffNote: "19:30 にデザートプレート。ろうそくは 1 本",
		source: "phone",
		isLocked: true,
	},
	{ tableIds: ["t-T1"], minute: 1245, duration: 105, party: 2, guestName: "梶原", source: "store_page" },
	{
		tableIds: ["t-T3"],
		minute: 1110,
		duration: 120,
		party: 2,
		guestName: "Alexandra Papadopoulou",
		source: "site_controller",
		lateMinutes: null,
	},
	{
		tableIds: ["t-T7"],
		minute: 1140,
		duration: 150,
		party: 6,
		guestName: "株式会社つばめ企画 総務 長谷部",
		source: "phone",
		courseId: "co-party",
		staffNote: "領収書を 2 枚に分ける",
		isLocked: true,
	},
	{ tableIds: ["t-C1"], minute: 1080, duration: 60, party: 1, guestName: null, source: "walk_in", status: "paid" },
	{
		tableIds: ["t-T5"],
		minute: 1170,
		duration: 120,
		party: 4,
		guestName: "三枝 ご家族",
		source: "store_page",
		allergies: ["えび", "そば"],
		childCount: 2,
		guestRequest: "子ども用のいすを 2 つお願いします",
	},
	{
		tableIds: ["t-個室松"],
		minute: 1140,
		duration: 180,
		party: 12,
		guestName: "東雲 PTA 役員会",
		source: "phone",
		courseId: "co-party",
		isLocked: true,
	},
	{
		tableIds: ["t-個室梅"],
		minute: 1170,
		duration: 150,
		party: 7,
		guestName: "伊集院 隆之介",
		source: "site_controller",
		courseId: "co-season",
		allergies: ["くるみ"],
		occasion: "接待",
		staffNote: "主賓は奥の席。名刺は受付で預からない",
	},
	{ tableIds: ["t-T12"], minute: 1050, duration: 90, party: 2, guestName: "門脇", source: "phone", status: "no_show" },
	{
		tableIds: [],
		minute: 1170,
		duration: 120,
		party: 5,
		guestName: "陳 美玲",
		source: "site_controller",
		guestRequest: "Vegetarian ×1",
	},
	{ tableIds: [], minute: 1215, duration: 105, party: 2, guestName: "野々村", source: "store_page" },
	{
		tableIds: ["t-T4"],
		minute: 1230,
		duration: 90,
		party: 4,
		guestName: "Nguyễn Thị Lan",
		source: "store_page",
		status: "requested",
	},
];

/** 今日の夜に空けておく卓。動かす先が 1 つも無いと、お試しで何も試せない */
const OPEN_TONIGHT: ReadonlySet<string> = new Set(["t-T6", "t-T11"]);

export function buildDemoState(
	serviceDate: string,
	options: { today: string; nowMs: number; size?: DemoSize },
): LedgerState {
	const { today, nowMs, size = "standard" } = options;
	const storeId = size === "large" ? "demo-large" : "demo";
	const random = randomFrom(`${storeId}:${serviceDate}`);
	const tableList = (size === "large" ? largeTables() : STANDARD_TABLES).map(tableOf);
	const zeroMs = toInstant(serviceDate, 0, DEMO_TIME_ZONE).getTime();
	const isToday = serviceDate === today;

	const drafts: Draft[] = isToday && size === "standard" ? [...TODAY_SPECIALS] : [];
	const weekday = dayOfWeek(serviceDate);
	const isBusyDay = weekday === 5 || weekday === 6;
	const fill = size === "large" ? 0.96 : isToday ? 0.62 : isBusyDay ? 0.8 : 0.5;
	const lunchFill = size === "large" ? 0.75 : weekday === 0 || weekday === 6 ? 0.55 : 0.35;
	/** その卓に座りそうな人数。1 人で 4 人卓に座る店はほとんど無い */
	const partyFor = (table: { minParty: number; maxParty: number }) => {
		const usual = Math.max(table.minParty, Math.ceil(table.maxParty * (0.5 + random() * 0.5)));
		return Math.min(table.maxParty, table.maxParty <= 2 && random() < 0.3 ? 1 : usual);
	};
	const isFree = (tableId: string, minute: number, duration: number) =>
		!drafts.some((d) => d.tableIds.includes(tableId) && d.minute < minute + duration && minute < d.minute + d.duration);
	for (const table of tableList) {
		const place = (from: number, last: number, chance: number, lengths: readonly number[]) => {
			let minute = from + Math.floor(random() * 4) * 15;
			while (minute <= last) {
				const duration = lengths[Math.floor(random() * lengths.length)]!;
				if (random() < chance && isFree(table.id, minute, duration)) {
					drafts.push({ tableIds: [table.id], minute, duration, party: partyFor(table) });
					minute += duration + Math.floor(random() * 2) * 15;
				} else minute += 30;
			}
		};
		place(11 * 60 + 30, 13 * 60 + 30, lunchFill, [60, 75, 90]);
		if (isToday && size === "standard" && OPEN_TONIGHT.has(table.id)) continue;
		place(17 * 60, 21 * 60 + 15, fill, [90, 105, 120, 120, 150]);
	}
	drafts.sort((a, b) => a.minute - b.minute);

	const reservations: Record<string, Reservation> = {};
	const seats: Record<string, SeatAssignment[]> = {};
	const courseLines: Record<string, CourseLine[]> = {};
	const nextGuest = guestDeck(
		random,
		drafts.map((draft) => draft.guestName ?? null),
	);
	drafts.forEach((draft, index) => {
		const id = `demo-${serviceDate}-${String(index + 1).padStart(3, "0")}`;
		const startMs = zeroMs + draft.minute * MINUTE;
		const endMs = startMs + draft.duration * MINUTE;
		const guest = nextGuest();
		const guestName = draft.guestName === undefined ? guest[0] : draft.guestName;
		const status = draft.status ?? statusAt(startMs, endMs, nowMs, random());
		const seatedMs = ["seated", "paid", "left"].includes(status) ? startMs + Math.floor(random() * 9) * MINUTE : null;
		// 早く帰った組もいる。卓割りの終わりは «実際に空いた時刻» になる
		const leftMs = status === "left" ? Math.min(endMs, nowMs - 5 * MINUTE) : null;
		const source = draft.source ?? SOURCES[Math.floor(random() * SOURCES.length)]!;
		const createdMs = startMs - (1 + Math.floor(random() * 12)) * 86_400_000 + Math.floor(random() * 600) * MINUTE;
		reservations[id] = {
			id,
			code: `${"ABCDEFGHJKLMNPQRSTUVWXYZ"[index % 24]}${100 + ((index * 37) % 900)}`,
			status,
			partySize: draft.party,
			childCount: draft.childCount ?? 0,
			startMs,
			endMs,
			serviceDate,
			servicePeriodId: draft.minute < 16 * 60 ? "p-lunch" : "p-dinner",
			source,
			sourceMedia: source === "site_controller" ? "グルメサイト" : null,
			sourceDishMediaId: null,
			externalId: source === "site_controller" ? `x${index}` : null,
			entryLinkId: null,
			referredFromStoreId: null,
			guestId: null,
			guestName,
			guestPhoneE164: guestName === null ? null : `+81900000${String(1000 + ((index * 131) % 9000))}`,
			guestEmail: null,
			guestLanguage: guest[1],
			guestRequest: draft.guestRequest ?? null,
			allergies: draft.allergies ?? (random() < 0.06 ? ["卵"] : []),
			occasion: draft.occasion ?? null,
			staffNote: draft.staffNote ?? null,
			tags: draft.tags ?? (random() < 0.12 ? ["常連"] : []),
			answers: {},
			riskFlags: [],
			isPrivateHire: false,
			seatTypeId: null,
			lockKind: draft.isLocked ? "table" : "none",
			lockReason: draft.isLocked ? "requested" : null,
			isUnassigned: draft.tableIds.length === 0,
			holdExpiresMs: null,
			requestExpiresMs: status === "requested" ? nowMs + 3 * 3_600_000 : null,
			overrideReason: null,
			lateMinutes: draft.lateMinutes ?? null,
			guestConfirmedMs: random() < 0.5 ? startMs - 86_400_000 : null,
			arrivedMs: null,
			seatedMs,
			paidMs: status === "paid" || status === "left" ? (leftMs ?? nowMs) - 6 * MINUTE : null,
			leftMs,
			cancelledMs: null,
			cancelledBy: null,
			cancelReason: null,
			billAmount: null,
			billCurrency: "JPY",
			paymentStatus: "none",
			isDisputed: false,
			takenByStaffId: source === "phone" ? "s-hall" : null,
			createdByKind:
				source === "phone" || source === "walk_in" ? "staff" : source === "ai_voice" ? "voice_ai" : "guest",
			createdById: null,
			createdMs,
			updatedMs: createdMs,
			lockNo: 1,
		};
		const isBlocking = !["left", "no_show", "cancelled"].includes(status);
		seats[id] = draft.tableIds.map((tableId) => ({
			tableId,
			startMs,
			endMs: leftMs ?? endMs,
			isBlocking,
			allowOverlap: false,
		}));
		if (draft.courseId) {
			const course = COURSES[draft.courseId]!;
			courseLines[id] = [
				{
					courseId: course.id,
					name: course.name,
					quantity: draft.party,
					unitAmount: null,
					currency: "JPY",
					note: null,
				},
			];
		}
	});

	return {
		storeId,
		serviceDate,
		timeZone: DEMO_TIME_ZONE,
		isHoliday: false,
		seq: 0,
		settings: SETTINGS,
		periods: [
			{
				id: "p-lunch",
				name: "昼",
				daysOfWeek: [0, 1, 2, 3, 4, 5, 6],
				startMinute: 690,
				endMinute: 900,
				lastEntryMinute: 840,
				isWebOpen: true,
			},
			{
				id: "p-dinner",
				name: "夜",
				daysOfWeek: [0, 1, 2, 3, 4, 5, 6],
				startMinute: 1020,
				endMinute: 1440,
				lastEntryMinute: 1320,
				isWebOpen: true,
			},
		],
		overrides: [],
		durationRules: [
			{ minParty: 1, maxParty: 2, servicePeriodId: "p-lunch", durationMinutes: 60 },
			{ minParty: 3, maxParty: 99, servicePeriodId: "p-lunch", durationMinutes: 90 },
			{ minParty: 1, maxParty: 2, servicePeriodId: null, durationMinutes: 90, shortMinutes: 60 },
			{ minParty: 3, maxParty: 6, servicePeriodId: null, durationMinutes: 120, shortMinutes: 90 },
			{ minParty: 7, maxParty: 99, servicePeriodId: null, durationMinutes: 150 },
		],
		areas: AREAS,
		seatTypes: SEAT_TYPES,
		tables: Object.fromEntries(tableList.map((table) => [table.id, table])),
		groups:
			size === "large"
				? []
				: [
						{ id: "g-12", name: "T1+T2", tableIds: ["t-T1", "t-T2"], minParty: 5, maxParty: 8, priority: 50 },
						{ id: "g-34", name: "T3+T4", tableIds: ["t-T3", "t-T4"], minParty: 5, maxParty: 8, priority: 51 },
						{ id: "g-56", name: "T5+T6", tableIds: ["t-T5", "t-T6"], minParty: 5, maxParty: 8, priority: 52 },
						{ id: "g-1112", name: "T11+T12", tableIds: ["t-T11", "t-T12"], minParty: 5, maxParty: 8, priority: 53 },
					],
		courses: COURSES,
		reservations,
		seats,
		courseLines,
		blocks:
			size === "large"
				? {}
				: {
						"b-terrace": {
							id: "b-terrace",
							tableId: "t-テラス2",
							startMs: zeroMs + 17 * 60 * MINUTE,
							endMs: zeroMs + 24 * 60 * MINUTE,
							seriesId: null,
							reason: "ヒーターの修理",
						},
					},
		waitlist: {},
		sections: {},
		inbox: isToday ? demoInbox(reservations, nowMs) : {},
		day: null,
	};
}

function statusAt(startMs: number, endMs: number, nowMs: number, dice: number): ReservationStatus {
	if (nowMs >= endMs) return "left";
	if (nowMs >= endMs - 20 * MINUTE) return dice < 0.5 ? "paid" : "seated";
	// 時刻を過ぎても来ていない組を少し残す（«15分遅れ» の札を見せる）
	if (nowMs >= startMs + 20 * MINUTE) return "seated";
	if (nowMs >= startMs) return dice < 0.75 ? "seated" : "confirmed";
	return "confirmed";
}

function demoInbox(reservations: Readonly<Record<string, Reservation>>, nowMs: number): Record<string, InboxItem> {
	const rows = Object.values(reservations);
	const pick = (name: string) => rows.find((row) => row.guestName === name)?.id ?? null;
	const items: [string, InboxItem["kind"], string | null, number][] = [
		["i-1", "request", pick("Nguyễn Thị Lan"), 14],
		["i-2", "new", pick("野々村"), 22],
		["i-3", "new", pick("陳 美玲"), 47],
		["i-4", "changed", pick("梶原"), 95],
	];
	return Object.fromEntries(
		items.map(([id, kind, reservationId, minutesAgo]) => [
			id,
			{
				id,
				kind,
				reservationId,
				payload: {},
				status: "open",
				handledBy: null,
				handledName: null,
				handledMs: null,
				createdMs: nowMs - minutesAgo * MINUTE,
			},
		]),
	);
}
