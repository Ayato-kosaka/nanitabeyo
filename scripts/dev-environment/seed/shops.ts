/**
 * #2194 開発環境に置く、架空の 3 店（居酒屋 24 卓・ビストロ 12 卓・100 卓の大箱）の形。
 * 予約そのものは shared/domain/ledger/demo が、本物の判定に 1 件ずつ通して作る。
 */
import { daysIn } from "@shared/domain/analytics";
import type { CalendarOverride } from "@shared/domain/availability";
import { type DemoShop, type DemoWish, emptyDemoStore } from "@shared/domain/ledger/demo";
import { buildLedgerState } from "@shared/domain/ledger/patch";
import type {
	LedgerCourse,
	LedgerSeatType,
	LedgerSettings,
	LedgerTable,
	LedgerTableGroup,
} from "@shared/domain/ledger/types";
import type { HoursSlot } from "@shared/domain/storeHours";
import { addDays, dayOfWeek } from "@shared/domain/serviceDate";
import { TABLE_GAP, tableSizeOf } from "@shared/domain/tableSize";
import { banquetGuest, type GuestBook } from "./guests";
import { randomOf, seedId } from "./ids";

const at = (hour: number, minute = 0) => hour * 60 + minute;

export type Shop = {
	key: "izakaya" | "bistro" | "hall";
	storeId: string;
	restaurantId: string;
	name: string;
	kana: string;
	/** URL に出る短い名前 */
	slug: string;
	phoneE164: string;
	address: string;
	latitude: number;
	longitude: number;
	headline: string;
	description: string;
	accessNote: string;
	budget: { lunch: number | null; dinner: number };
	/** 曜日（0 = 日曜）ごとの営業時間 */
	week: readonly (readonly HoursSlot[])[];
	courses: readonly (LedgerCourse & { description: string; photos: readonly string[] })[];
	staff: readonly { id: string; name: string }[];
	/** その日の店の休みと、いつもと違う営業 */
	overridesOn: (serviceDate: string) => readonly (CalendarOverride & { note: string; publicNote: string | null })[];
	isClosed: (serviceDate: string) => boolean;
	/** 客の入り方。直近ほど少しずつ増え、これからの 1 日だけ予約が少ない（today から数える） */
	demo: (guests: GuestBook, today: string) => DemoShop;
};

type TableInput = Pick<LedgerTable, "name" | "minParty" | "maxParty"> & Partial<LedgerTable>;
type AreaInput = {
	name: string;
	/** フロア図の幅。入りきらない卓は、次の段へ送る */
	width: number;
	/** 種類ごとのまとまり。まとまりが変わると、新しい段から並べる */
	rows: readonly (readonly TableInput[])[];
};
type SeatTypeInput = Pick<LedgerSeatType, "name" | "kind">;

type ShopInput = Omit<Shop, "storeId" | "restaurantId" | "staff" | "courses" | "isClosed" | "demo" | "overridesOn"> & {
	staffNames: readonly string[];
	settings: Partial<LedgerSettings>;
	seatTypes: Readonly<Record<string, SeatTypeInput>>;
	areas: readonly AreaInput[];
	/** 隣どうしで使う卓 */
	pairs: readonly (readonly [string, string])[];
	courses: readonly (Partial<LedgerCourse> & {
		name: string;
		description: string;
		photos: readonly string[];
		usual?: "lunch" | "dinner";
	})[];
	lunch: { startMinute: number; endMinute: number; lastEntryMinute: number; days: readonly number[] } | null;
	dinner: { startMinute: number; endMinute: number; lastEntryMinute: number; days: readonly number[] };
	/** 曜日（0 = 日曜）ごとの、成り行きの予約の組数 */
	groupsByDay: readonly number[];
	demo: Pick<DemoShop, "lunchShare" | "spend" | "waiting"> & {
		/** 曜日（0 = 日曜）ごとの、ウォークインの組数の目安 */
		walkInsByDay: readonly number[];
		/** ウォークインの 1 人あたりの会計の目安（円） */
		walkInSpend: number;
		/** 成り行きの客のうち、顧客の一覧にいる人の割合 */
		knownShare: number;
		/** そのほかの客のうち、はじめての予約で顧客として登録される人の割合 */
		newShare: number;
		featured: (wishes: FeaturedInput) => readonly DemoWish[];
		block?: { table: string; startMinute: number; endMinute: number; reason: string };
	};
};
type FeaturedInput = {
	random: () => number;
	course: (name: string) => LedgerCourse;
	seatType: (key: string) => string;
	guests: GuestBook;
	serviceDate: string;
	isToday: boolean;
};

const everyDay = [0, 1, 2, 3, 4, 5, 6];
/** 予約の経路。電話とアプリが多く、店舗のサイトと外部の予約サイトが続く */
const SOURCES: DemoShop["sources"] = [
	["phone", 34],
	["store_page", 17],
	["store_site", 13],
	["site_controller", 16],
	["ai_voice", 5],
	["ai_chat", 2],
];
/** 小さい順に足した番号の卓。例: numbered("A", 3, {...}) → A1・A2・A3 */
const numbered = (prefix: string, count: number, table: Omit<TableInput, "name">, first = 1): TableInput[] =>
	Array.from({ length: count }, (_, index) => ({ ...table, name: `${prefix}${first + index}` }));

/** 台帳の行は、並んだ項目の順のまま 1 つの INSERT になる。どの行も同じ順にそろえる */
const inOrder = <T extends object>(row: T): T =>
	Object.fromEntries(Object.entries(row).sort(([a], [b]) => (a < b ? -1 : 1))) as T;

/** 在席時間の規則に設定できる人数の上限（receptionInput と同じ）。超える値があると、店舗が設定を保存できない */
const MAX_RULE_PARTY = 99;
/** フロア図の卓の位置と大きさ。左上から順に並べ、カウンターは 1 段の全幅に置く */
function placeRows({ width: areaWidth, rows }: AreaInput) {
	let y = 0;
	const tables = rows.flatMap((row) => {
		let [x, rowHeight] = [0, 0];
		const placed = row.map((table) => {
			const size = tableSizeOf(table.maxParty, table.shape);
			const width = table.shape === "counter" ? areaWidth : size.width;
			if (x > 0 && x + width > areaWidth) {
				[x, y] = [0, y + rowHeight + TABLE_GAP];
				rowHeight = 0;
			}
			const box = { posX: x, posY: y, width, height: size.height };
			x += width + TABLE_GAP;
			rowHeight = Math.max(rowHeight, size.height);
			return { ...table, ...box };
		});
		y += rowHeight + TABLE_GAP;
		return placed;
	});
	return { tables, height: y - TABLE_GAP };
}

function shopOf(input: ShopInput): Shop {
	const { key } = input;
	const id = (name: string) => seedId(`${key}:${name}`);
	const seatType = (name: string) => id(`seat-type:${name}`);
	const seatTypes: LedgerSeatType[] = Object.entries(input.seatTypes).map(([name, item], sortOrder) => ({
		id: seatType(name),
		isWebVisible: true,
		isSmoking: false,
		sortOrder,
		...item,
	}));
	const areas = input.areas.map((area, sortOrder) => ({
		id: id(`area:${area.name}`),
		name: area.name,
		width: area.width,
		height: placeRows(area).height,
		sortOrder,
	}));
	const tables: LedgerTable[] = input.areas.flatMap((area) =>
		placeRows(area).tables.map(({ seatTypeId, ...table }) =>
			inOrder({
				id: id(`table:${table.name}`),
				areaId: id(`area:${area.name}`),
				seatTypeId: seatType(seatTypeId ?? "table"),
				earlyMinParty: null,
				priority: 100 + table.maxParty,
				isShared: false,
				isWebSellable: true,
				isActive: true,
				rotation: 0,
				shape: "rect" as const,
				sortOrder: 0,
				...table,
			}),
		),
	);
	tables.forEach((table, index) => (table.sortOrder = index));
	const tableOf = (name: string): LedgerTable => {
		const found = tables.find((table) => table.name === name);
		if (!found) throw new Error(`卓がありません: ${input.name} ${name}`);
		return found;
	};
	const groups: LedgerTableGroup[] = input.pairs.map((names) => {
		const members = names.map(tableOf);
		return {
			id: id(`group:${names.join("+")}`),
			name: names.join("+"),
			tableIds: members.map((table) => table.id),
			minParty: Math.max(...members.map((table) => table.maxParty)) + 1,
			maxParty: members.reduce((sum, table) => sum + table.maxParty, 0),
			priority: 500,
		};
	});
	const periodIds = { lunch: id("period:lunch"), dinner: id("period:dinner") };
	const courses = input.courses.map(({ usual = "dinner", ...course }, sortOrder) => ({
		id: id(`course:${course.name}`),
		priceAmount: null,
		priceCurrency: "JPY",
		priceUnit: "person" as const,
		durationMinutes: null,
		minParty: 1,
		maxParty: 100,
		leadMinutes: 0,
		cutoffDays: null,
		cutoffMinute: null,
		dailyLimit: null,
		daysOfWeek: [],
		availableFrom: null,
		availableUntil: null,
		servicePeriodIds: [periodIds[usual]],
		seatTypeIds: [],
		isWebVisible: true,
		isActive: true,
		sortOrder,
		...course,
	}));
	const course = (name: string): LedgerCourse => {
		const found = courses.find((item) => item.name === name);
		if (!found) throw new Error(`コースがありません: ${input.name} ${name}`);
		const { description: _description, photos: _photos, ...ledger } = found;
		return inOrder(ledger);
	};
	const staff = input.staffNames.map((name) => ({ id: id(`staff:${name}`), name }));
	const periods = [
		...(input.lunch ? [{ ...input.lunch, id: periodIds.lunch, name: "ランチ" }] : []),
		{ ...input.dinner, id: periodIds.dinner, name: "ディナー" },
	].map(({ days, ...period }) => ({ ...period, daysOfWeek: [...days], isWebOpen: true }));
	const openDays = new Set(periods.flatMap((period) => period.daysOfWeek));

	const overridesOn: Shop["overridesOn"] = (serviceDate) => {
		const monthDay = serviceDate.slice(5);
		if (key !== "hall" && ["12-31", "01-01", "01-02"].includes(monthDay)) {
			const note = "年末年始のお休み";
			return [{ kind: "closed", startMinute: null, endMinute: null, seatTypeId: null, note, publicNote: note }];
		}
		return [];
	};
	const isClosed = (serviceDate: string) =>
		!openDays.has(dayOfWeek(serviceDate)) || overridesOn(serviceDate).some((item) => item.kind === "closed");

	const demo = (guests: GuestBook, today: string): DemoShop => {
		const { knownShare, newShare, walkInsByDay, featured, block, ...rest } = input.demo;
		/** 4 週間で 6% ほどの伸び。半年より前は同じ */
		const growthOn = (serviceDate: string) =>
			Math.max(0.7, 1 - 0.0022 * Math.max(0, daysIn({ from: serviceDate, to: today }) - 1));
		/** 予約の少ない日。週間レポートの «今後7日間の予約» に、平均との差が出る */
		const quietDate = [2, 3, 4, 5, 6]
			.map((offset) => addDays(today, offset))
			.find((date) => !isClosed(date) && [0, 1, 2, 3].includes(dayOfWeek(date)));
		// ウォークインは、夜 2・昼 1 の割合で来る
		const services = [input.dinner, input.dinner, input.lunch ?? input.dinner];
		return {
			...rest,
			staff,
			idOf: id,
			empty: ({ serviceDate, timeZone }) => {
				const practice = emptyDemoStore({ serviceDate, timeZone });
				return buildLedgerState({
					storeId: id("store"),
					serviceDate,
					timeZone: practice.timeZone,
					isHoliday: practice.isHoliday,
					seq: 0,
					settings: { ...practice.settings, ...input.settings },
					periods,
					overrides: overridesOn(serviceDate).map(({ note: _note, publicNote: _public, ...item }) => item),
					durationRules: practice.durationRules
						.filter((rule) => input.lunch || !rule.servicePeriodId)
						.map((rule) => ({
							...rule,
							maxParty: rule.maxParty === 20 ? MAX_RULE_PARTY : rule.maxParty,
							servicePeriodId: rule.servicePeriodId && periodIds.lunch,
						})),
					areas,
					seatTypes,
					tables,
					groups,
					courses: courses.map((item) => course(item.name)),
					reservations: [],
					seats: [],
					courseLines: [],
					blocks: [],
					waitlist: [],
					sections: [],
					inbox: [],
					day: null,
				});
			},
			featured: (serviceDate) =>
				featured({
					random: randomOf(`${key}:featured:${serviceDate}`),
					course,
					seatType,
					guests,
					serviceDate,
					isToday: serviceDate === today,
				}),
			groupCount: (serviceDate) => {
				const usual = input.groupsByDay[dayOfWeek(serviceDate)];
				const share = serviceDate === quietDate ? 0.05 : growthOn(serviceDate);
				// 同じ曜日でも、日によって 1 割ほど上下する
				return Math.round(usual * share * (0.9 + randomOf(`${key}:groups:${serviceDate}`)() * 0.2));
			},
			walkIns: (serviceDate) => {
				const random = randomOf(`${key}:walk-ins:${serviceDate}`);
				const count = Math.round(walkInsByDay[dayOfWeek(serviceDate)] * growthOn(serviceDate) * (0.8 + random() * 0.4));
				return Array.from({ length: count }, () => {
					const { startMinute, lastEntryMinute } = services[Math.floor(random() * services.length)];
					return startMinute + 5 + Math.floor((random() * (lastEntryMinute - startMinute - 5)) / 5) * 5;
				}).toSorted((a, b) => a - b);
			},
			sources: SOURCES,
			guest: (serviceDate, random) => {
				if (random() < knownShare) return guests.pick(key, serviceDate, random);
				return random() < newShare ? guests.newcomer(key, serviceDate, random) : guests.passerBy(random);
			},
			usualCourse: {
				lunch: input.lunch ? course(input.courses.find((item) => item.usual === "lunch")!.name) : undefined,
				dinner: course(input.courses[0].name),
			},
			counterSeatTypeId: input.seatTypes.counter && seatType("counter"),
			sections: staff
				.slice(0, 3)
				.map((_, index) => tables.filter((_table, i) => i % 3 === index).map((table) => table.id)),
			block: block && {
				tableId: tableOf(block.table).id,
				startMinute: block.startMinute,
				endMinute: block.endMinute,
				reason: block.reason,
			},
		};
	};
	return {
		key,
		storeId: id("store"),
		restaurantId: id("restaurant"),
		name: input.name,
		kana: input.kana,
		slug: input.slug,
		phoneE164: input.phoneE164,
		address: input.address,
		latitude: input.latitude,
		longitude: input.longitude,
		headline: input.headline,
		description: input.description,
		accessNote: input.accessNote,
		budget: input.budget,
		week: input.week,
		courses,
		staff,
		overridesOn,
		isClosed,
		demo,
	};
}

const night: HoursSlot[] = [{ openMinute: at(17), closeMinute: at(24) }];
const izakaya = shopOf({
	key: "izakaya",
	name: "見本酒場 駅前店",
	kana: "ミホンサカバ エキマエテン",
	slug: "mihon-sakaba",
	phoneE164: "+81300000001",
	address: "東京都千代田区見本町1-1 見本ビル1階",
	latitude: 35.6852,
	longitude: 139.7673,
	headline: "炭火の焼き鳥と、その日の魚",
	description:
		"カウンターと個室のある、24卓の居酒屋です。焼き鳥は備長炭で1本ずつ、刺身はその日に入った魚を出しています。お子様連れの方は、小上がりをお使いください。",
	accessNote: "見本駅の東口から歩いて3分。1階に花屋のあるビルです。",
	budget: { lunch: null, dinner: 4500 },
	week: everyDay.map(() => night),
	staffNames: ["田中 さやか", "高橋 誠", "小林 結衣", "松田 陸", "野口 梓", "原 大和"],
	settings: { arrivalMaxGroups: 6, freezeMode: "manual_confirm" },
	seatTypes: {
		table: { name: "テーブル", kind: "table" },
		counter: { name: "カウンター", kind: "counter" },
		tatami: { name: "小上がり", kind: "tatami" },
		room: { name: "個室", kind: "private_room" },
	},
	areas: [
		{
			name: "ホール",
			width: 880,
			rows: [
				[
					{
						name: "カウンター",
						minParty: 1,
						maxParty: 8,
						shape: "counter",
						isShared: true,
						seatTypeId: "counter",
						priority: 300,
					},
				],
				numbered("A", 5, { minParty: 1, maxParty: 2 }),
				numbered("B", 9, { minParty: 1, maxParty: 4, earlyMinParty: 2 }),
			],
		},
		{
			name: "小上がり・個室",
			width: 940,
			rows: [
				[
					...numbered("座", 5, { minParty: 2, maxParty: 6, seatTypeId: "tatami" }),
					...numbered("個室", 2, { minParty: 4, maxParty: 8, seatTypeId: "room", priority: 400 }),
				],
				numbered("個室", 2, { minParty: 8, maxParty: 20, seatTypeId: "room", priority: 420 }, 3),
			],
		},
	],
	pairs: [
		["B1", "B2"],
		["B3", "B4"],
		["B6", "B7"],
		["座1", "座2"],
	],
	courses: [
		{
			name: "おまかせ8品コース",
			priceAmount: 4500,
			durationMinutes: 120,
			minParty: 2,
			maxParty: 20,
			description: "刺身・焼き鳥・土鍋ごはんまで。苦手なものは、予約のときに教えてください。",
			photos: ["d-sashimi", "d-yakitori"],
		},
		{
			name: "飲み放題つき宴会コース",
			priceAmount: 5500,
			durationMinutes: 150,
			minParty: 4,
			maxParty: 40,
			cutoffDays: 1,
			cutoffMinute: at(21),
			description: "生ビールを含む30種が2時間飲み放題。鍋か焼き物を選べます。",
			photos: ["d-nabe", "d-beer"],
		},
		{
			name: "鍋と〆のコース",
			priceAmount: 5000,
			durationMinutes: 120,
			minParty: 2,
			maxParty: 12,
			dailyLimit: 10,
			description: "鶏だしの寄せ鍋。〆は雑炊かうどんを選べます。",
			photos: ["d-nabe"],
		},
	],
	lunch: null,
	dinner: { startMinute: at(17), endMinute: at(24), lastEntryMinute: at(22, 30), days: everyDay },
	groupsByDay: [28, 17, 19, 22, 27, 45, 50],
	demo: {
		lunchShare: 0,
		spend: { lunch: 1500, dinner: 4600 },
		knownShare: 0.4,
		newShare: 0.75,
		walkInsByDay: [12, 6, 7, 7, 9, 14, 16],
		walkInSpend: 3300,
		waiting: [
			{ kind: "cancellation", minute: at(14), partySize: 4, guestName: "村上 恵子", desired: [at(19), at(20)] },
			{ kind: "walk_in", minute: at(18, 55), partySize: 2, guestName: "遠藤" },
			{ kind: "walk_in", minute: at(19, 5), partySize: 3, guestName: "James", guestLanguage: "en" },
		],
		block: { table: "B9", startMinute: at(17), endMinute: at(18, 30), reason: "照明の修理" },
		featured: ({ random, course, seatType, guests, serviceDate, isToday }) => [
			{
				minute: at(18, 30),
				partySize: 12 + Math.floor(random() * 6),
				source: "phone",
				course: course("飲み放題つき宴会コース"),
				seatTypeId: seatType("room"),
				daysBefore: 21,
				details: {
					...banquetGuest(random),
					staffNote: "領収書を2枚に分ける。乾杯のあとに料理を提供する",
					tags: ["団体", "領収書"],
				},
			},
			{
				minute: at(19),
				partySize: 2,
				source: "store_page",
				course: course("おまかせ8品コース"),
				daysBefore: 12,
				details: {
					...guests.pick("izakaya", serviceDate, random),
					occasion: "誕生日",
					guestRequest: "デザートの皿に「お誕生日おめでとう」と入れてください",
					tags: ["誕生日"],
				},
			},
			{
				minute: at(17, 30),
				partySize: 4,
				source: "store_page",
				childCount: 2,
				seatTypeId: seatType("tatami"),
				daysBefore: 5,
				details: {
					...guests.pick("izakaya", serviceDate, random),
					allergies: ["えび", "かに"],
					guestRequest: "お子様用椅子を2脚お願いします",
					tags: ["お子様用椅子"],
				},
			},
			{
				minute: at(20),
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
				minute: at(18, 45),
				partySize: 2,
				source: "phone",
				daysBefore: 6,
				fate: "late",
				details: {
					...guests.pick("izakaya", serviceDate, random),
					// 遅れの連絡は当日に受ける。先の日付の予約に付けると、内容が矛盾する
					...(isToday && { lateMinutes: 30, staffNote: "電車の遅延のため、30分ほど遅れるとお電話あり" }),
				},
			},
			{
				minute: at(19, 30),
				partySize: 2 + Math.floor(random() * 3),
				source: "phone",
				course: course("おまかせ8品コース"),
				daysBefore: 4,
				fate: random() < 0.45 ? "no_show" : undefined,
				details: guests.pick("izakaya", serviceDate, random),
			},
			{
				minute: at(20),
				partySize: 4,
				source: "store_page",
				daysBefore: 8,
				fate: "cancelled",
				details: guests.pick("izakaya", serviceDate, random),
			},
		],
	},
});

const bistroDays = [0, 2, 3, 4, 5, 6];
const bistroSlots: HoursSlot[] = [
	{ openMinute: at(11, 30), closeMinute: at(15) },
	{ openMinute: at(17, 30), closeMinute: at(22, 30) },
];
const bistro = shopOf({
	key: "bistro",
	name: "ビストロ ミホン",
	kana: "ビストロ ミホン",
	slug: "bistro-mihon",
	phoneE164: "+81300000002",
	address: "東京都港区見本台2-3-4",
	latitude: 35.6692,
	longitude: 139.7418,
	headline: "ふだん着で来られる、12卓のビストロ",
	description:
		"ステーキ・フリットと季節の前菜、グラスで飲めるワインの店です。昼は日替わりのプレート、夜はアラカルトとコースを出しています。記念日のプレートは無料でお作りします。",
	accessNote: "見本台駅の2番出口から坂を上って5分。青い扉が目印です。",
	budget: { lunch: 1800, dinner: 7000 },
	week: everyDay.map((day) => (bistroDays.includes(day) ? bistroSlots : [])),
	staffNames: ["白石 葵", "藤本 悠", "三浦 紗季", "大野 圭"],
	settings: {
		arrivalMaxGroups: 3,
		webMaxParty: 6,
		webLeadMinutes: 120,
		freezeMode: "auto",
		freezeMinutesBeforeOpen: 60,
	},
	seatTypes: {
		table: { name: "テーブル", kind: "table" },
		counter: { name: "カウンター", kind: "counter" },
		terrace: { name: "テラス", kind: "terrace" },
		room: { name: "個室", kind: "private_room" },
	},
	areas: [
		{
			name: "店内",
			width: 760,
			rows: [
				[
					{
						name: "カウンター",
						minParty: 1,
						maxParty: 5,
						shape: "counter",
						isShared: true,
						seatTypeId: "counter",
						priority: 300,
					},
				],
				numbered("T", 5, { minParty: 1, maxParty: 2 }),
				[
					...numbered("T", 3, { minParty: 2, maxParty: 4, earlyMinParty: 2 }, 6),
					{ name: "個室", minParty: 4, maxParty: 8, seatTypeId: "room", priority: 400 },
				],
				numbered("テラス", 2, { minParty: 1, maxParty: 3, shape: "round", seatTypeId: "terrace", priority: 200 }),
			],
		},
	],
	pairs: [
		["T1", "T2"],
		["T6", "T7"],
	],
	courses: [
		{
			name: "季節のコース5皿",
			priceAmount: 6800,
			durationMinutes: 150,
			minParty: 1,
			maxParty: 8,
			description: "前菜2皿・魚・肉・デザート。食べられないものは、別の皿に替えます。",
			photos: ["d-zensai", "d-steak-frites"],
		},
		{
			name: "記念日のコース",
			priceAmount: 9000,
			durationMinutes: 150,
			minParty: 2,
			maxParty: 6,
			dailyLimit: 4,
			cutoffDays: 1,
			description: "乾杯の1杯と、名前を入れたデザートの皿つき。",
			photos: ["d-creme-brulee"],
		},
		{
			name: "昼のコース",
			usual: "lunch",
			priceAmount: 3200,
			durationMinutes: 90,
			description: "前菜・メイン・デザートの3皿。",
			photos: ["d-pasta"],
		},
	],
	lunch: { startMinute: at(11, 30), endMinute: at(15), lastEntryMinute: at(13, 45), days: bistroDays },
	dinner: { startMinute: at(17, 30), endMinute: at(22, 30), lastEntryMinute: at(20, 30), days: bistroDays },
	groupsByDay: [17, 0, 11, 12, 13, 19, 21],
	demo: {
		lunchShare: 0.4,
		spend: { lunch: 2100, dinner: 7200 },
		knownShare: 0.6,
		newShare: 0.75,
		walkInsByDay: [5, 0, 3, 3, 3, 4, 6],
		walkInSpend: 3400,
		waiting: [
			{ kind: "cancellation", minute: at(12), partySize: 2, guestName: "森下 直美", desired: [at(18), at(20)] },
		],
		block: { table: "テラス2", startMinute: at(17, 30), endMinute: at(19), reason: "雨のあとの片付け" },
		featured: ({ random, course, guests, serviceDate }) => [
			{
				minute: at(19),
				partySize: 2,
				source: "store_page",
				course: course("記念日のコース"),
				daysBefore: 15,
				details: {
					...guests.pick("bistro", serviceDate, random),
					occasion: "結婚記念日",
					guestRequest: "デザートの皿に「10周年」と入れてください",
					tags: ["記念日"],
				},
			},
			{
				minute: at(18),
				partySize: 2,
				source: "store_page",
				daysBefore: 7,
				details: { guestName: "María Fernanda González Rodríguez", guestLanguage: "es" },
			},
			{
				minute: at(12),
				partySize: 3,
				source: "phone",
				daysBefore: 3,
				details: { ...guests.pick("bistro", serviceDate, random), allergies: ["小麦"], tags: [] },
			},
			{
				minute: at(19, 30),
				partySize: 4,
				source: "phone",
				daysBefore: 10,
				fate: random() < 0.25 ? "no_show" : undefined,
				details: guests.pick("bistro", serviceDate, random),
			},
			{
				minute: at(20),
				partySize: 2,
				source: "store_page",
				course: course("記念日のコース"),
				daysBefore: 6,
				fate: "cancelled",
				details: guests.pick("bistro", serviceDate, random),
			},
		],
	},
});

const hallSlots: HoursSlot[] = [{ openMinute: at(11), closeMinute: at(23) }];
const hall = shopOf({
	key: "hall",
	name: "ミホン大食堂",
	kana: "ミホンダイショクドウ",
	slug: "mihon-hall",
	phoneE164: "+81300000003",
	address: "東京都台東区見本橋5-6-7見本プラザ1〜3階",
	latitude: 35.7101,
	longitude: 139.7787,
	headline: "3フロア・100卓。大人数の集まりに",
	description:
		"1階は食堂、2階はゆったりしたテーブル席、3階は宴会場です。4名から120名までの集まりに使えます。観光の団体の昼食も受けています。",
	accessNote: "見本橋駅の改札を出て右、見本プラザの1階から入ってください。車いすでも3階まで上がれます。",
	budget: { lunch: 1300, dinner: 4000 },
	week: everyDay.map(() => hallSlots),
	staffNames: ["橘 美穂", "堀 隆", "杉浦 早紀", "内海 翔", "岩田 望", "西 詩織", "浜田 悟", "秋山 凛"],
	settings: { arrivalMaxGroups: 24, webMaxParty: 12, freezeMode: "manual_confirm", freezeMinutesBeforeOpen: 60 },
	seatTypes: {
		table: { name: "テーブル", kind: "table" },
		sofa: { name: "ソファ", kind: "sofa" },
		terrace: { name: "テラス", kind: "terrace" },
		room: { name: "宴会場", kind: "semi_private" },
	},
	areas: [
		{
			name: "1階 食堂",
			width: 1240,
			rows: [
				numbered("1-", 14, { minParty: 1, maxParty: 2 }),
				numbered("1-", 22, { minParty: 1, maxParty: 4, earlyMinParty: 2 }, 15),
				numbered("1-", 4, { minParty: 4, maxParty: 6 }, 37),
			],
		},
		{
			name: "2階",
			width: 1240,
			rows: [
				numbered("2-", 24, { minParty: 2, maxParty: 4 }),
				numbered("2-", 11, { minParty: 3, maxParty: 6, seatTypeId: "sofa" }, 25),
			],
		},
		{
			name: "3階 宴会場",
			width: 1180,
			rows: [numbered("3-", 15, { minParty: 6, maxParty: 12, seatTypeId: "room", priority: 300 })],
		},
		{
			name: "テラス",
			width: 630,
			rows: [
				numbered("テラス", 10, {
					minParty: 1,
					maxParty: 4,
					shape: "round",
					seatTypeId: "terrace",
					priority: 250,
				}),
			],
		},
	],
	pairs: [
		["1-15", "1-16"],
		["1-17", "1-18"],
		["1-23", "1-24"],
		["2-1", "2-2"],
		["2-8", "2-9"],
		["3-1", "3-2"],
		["3-3", "3-4"],
		["3-6", "3-7"],
		["3-11", "3-12"],
	],
	courses: [
		{
			name: "宴会コース10品",
			priceAmount: 4000,
			durationMinutes: 150,
			minParty: 4,
			maxParty: 120,
			cutoffDays: 2,
			description: "大皿で10品。飲み放題は席で足せます。",
			photos: ["d-karaage", "d-nabe"],
		},
		{
			name: "飲み放題つき8品",
			priceAmount: 5000,
			durationMinutes: 150,
			minParty: 4,
			maxParty: 120,
			cutoffDays: 1,
			description: "2時間の飲み放題つき。",
			photos: ["d-beer", "d-yakitori"],
		},
		{
			name: "団体の昼食",
			usual: "lunch",
			priceAmount: 1800,
			durationMinutes: 60,
			minParty: 1,
			maxParty: 120,
			description: "席に着いてから10分で出せる定食です。",
			photos: ["d-onigiri"],
		},
	],
	lunch: { startMinute: at(11), endMinute: at(16), lastEntryMinute: at(15), days: everyDay },
	dinner: { startMinute: at(16), endMinute: at(23), lastEntryMinute: at(21, 30), days: everyDay },
	groupsByDay: [130, 78, 82, 88, 96, 140, 150],
	demo: {
		lunchShare: 0.45,
		spend: { lunch: 1400, dinner: 4100 },
		knownShare: 0.12,
		newShare: 0.2,
		walkInsByDay: [38, 22, 23, 24, 26, 36, 42],
		walkInSpend: 1900,
		waiting: [
			{ kind: "cancellation", minute: at(13), partySize: 6, guestName: "大塚 彩", desired: [at(18), at(20)] },
			...[at(12, 5), at(12, 12), at(18, 40), at(18, 48), at(18, 55), at(19, 2)].map((minute, index) => ({
				kind: "walk_in" as const,
				minute,
				partySize: 2 + (index % 4),
				guestName: ["今井", "Chen", "平野", "上田", "Smith", "菅原"][index],
				guestLanguage: index % 3 === 1 ? "en" : "ja",
			})),
		],
		featured: ({ random, course, seatType, guests, serviceDate }) => [
			...[at(12), at(18), at(18, 30), at(19)].map(
				(minute, index): DemoWish => ({
					minute,
					partySize: 14 + Math.floor(random() * 10),
					source: index === 0 ? "phone" : "staff",
					course: course(index === 0 ? "団体の昼食" : "宴会コース10品"),
					seatTypeId: seatType("room"),
					daysBefore: 25 - index * 4,
					details: {
						...banquetGuest(random),
						tags: ["団体"],
						staffNote: index === 0 ? "観光バスで到着。5分前に電話が来る" : null,
					},
				}),
			),
			{
				minute: at(18),
				partySize: 5,
				source: "store_page",
				childCount: 2,
				daysBefore: 6,
				details: {
					...guests.pick("hall", serviceDate, random),
					allergies: ["卵", "乳"],
					guestRequest: "ベビーカーのまま入れる席をお願いします",
					tags: ["ベビーカー"],
				},
			},
			{
				minute: at(12, 30),
				partySize: 2,
				source: "store_page",
				daysBefore: 4,
				details: { guestName: "王 芳", guestLanguage: "zh-TW", allergies: ["そば"] },
			},
			...Array.from(
				{ length: 3 },
				(_, index): DemoWish => ({
					minute: at(18 + index, 15),
					partySize: 3,
					source: "phone",
					daysBefore: 5,
					fate: (["late", "no_show", "cancelled"] as const)[index],
					details: guests.pick("hall", serviceDate, random),
				}),
			),
		],
	},
});

export const SHOPS: readonly Shop[] = [izakaya, bistro, hall];
export const datesFrom = (first: string, count: number): string[] =>
	Array.from({ length: count }, (_, index) => addDays(first, index));
