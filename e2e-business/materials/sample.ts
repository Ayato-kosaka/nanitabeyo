import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Page, Route } from "@playwright/test";
import type {
	Breakdown,
	DayFacts,
	DayReport,
	DiscoveryCounts,
	DiscoveryDay,
	DiscoveryReport,
	PostReport,
	ReservationReport,
	SlotCount,
	WeekReport,
} from "@shared/contracts/analytics";
import type { CouponList } from "@shared/contracts/coupons";
import type { GuestCard, GuestDetail, GuestList, GuestVisit, GuestVisits } from "@shared/contracts/guests";
import type { GuestCalendar } from "@shared/contracts/guestBooking";
import type { StoreHome } from "@shared/contracts/home";
import type { Me } from "@shared/contracts/identity";
import type { LedgerCalendar } from "@shared/contracts/ledger";
import type { SetupStatus, StoreCalendar, StoreFloor } from "@shared/contracts/stores";
import type { VisitCounts } from "@shared/domain/analytics";
import type { LedgerState } from "@shared/domain/ledger/types";
import type { MenuItem } from "@shared/domain/menu";
import { addDays, dayOfWeek } from "@shared/domain/serviceDate";
import { planFloor, PUBLISH_CHECKS, SETUP_STEPS, type SeatCounts, type SetupStep } from "@shared/domain/storeSetup";
import { categoryOf, idOf, openDishes, pictureOf, type FakeDishes } from "../support/dishes";
import { GUEST_ID } from "../support/guests";
import { insightsData } from "../support/insights";
import { after, movableLedger, type Movable } from "../support/moves";
import { FakeStore, ledgerOf, STORE_ID } from "../support/store";
import { openSetup } from "../support/storeSetup";
import { TODAY } from "../support/test";

/**
 * 操作動画で使用する見本の店舗。試験の見本は、はみ出しを見つけるための長い名称と単色の画像を含むため、
 * 動画では、料理名と写真が一致するこの見本を使用する。
 *
 * 写真はリポジトリに含めない。MATERIALS_PHOTOS に、縦長の写真（<名前>.jpg）を置いたフォルダを指定する。
 * 指定が無い場合は、試験と同じ単色の画像で撮影する。
 */
const DIR = process.env.MATERIALS_PHOTOS;
export const photoFile = (name: string) => ({
	name: `${name}.jpg`,
	mimeType: "image/jpeg",
	buffer: DIR ? readFileSync(join(DIR, `${name}.jpg`)) : Buffer.from("photo"),
});
const pictures = new Map<string, string>();
export function photoOf(name: string): string {
	if (!DIR) return pictureOf(0);
	const known = pictures.get(name) ?? `data:image/jpeg;base64,${photoFile(name).buffer.toString("base64")}`;
	pictures.set(name, known);
	return known;
}

type Dish = { name: string; category: string; section: string; price: number; photo: string; description?: string };
export const DISHES: readonly Dish[] = [
	{ name: "刺身の盛り合わせ", category: "刺身", section: "おすすめ", price: 1480, photo: "sashimi" },
	{ name: "焼き鳥の盛り合わせ", category: "焼き鳥", section: "おすすめ", price: 1180, photo: "yakitori" },
	{ name: "寄せ鍋", category: "鍋料理", section: "おすすめ", price: 1980, photo: "nabe" },
	{ name: "もつ煮込み", category: "もつ煮込み", section: "一品料理", price: 640, photo: "motsu-nikomi" },
	{ name: "だし巻き卵", category: "卵焼き", section: "一品料理", price: 580, photo: "dashimaki" },
	{ name: "ポテトサラダ", category: "ポテトサラダ", section: "一品料理", price: 460, photo: "potato-salad" },
	{ name: "おにぎり", category: "おにぎり", section: "ご飯もの", price: 380, photo: "onigiri" },
	{ name: "生ビール", category: "ビール", section: "飲み物", price: 600, photo: "beer" },
	{ name: "レモンサワー", category: "サワー", section: "飲み物", price: 520, photo: "lemon-sour" },
];
/** 公開の条件（10 品以上）を満たす品数にするため、料理の一覧だけに加える 1 品 */
const DESSERT: Dish = {
	name: "クレームブリュレ",
	category: "クレームブリュレ",
	section: "デザート",
	price: 480,
	photo: "creme-brulee",
};

/** 料理の画面。登録した内容は、その場で一覧に反映される */
export async function openSampleDishes(page: Page, uploads: readonly string[] = []): Promise<FakeDishes> {
	const dishes = await openDishes(page, 1);
	const { catalog } = dishes;
	const [blank] = catalog.items as [MenuItem];
	const list = [...DISHES, DESSERT];
	const sections = [...new Set(list.map(({ section }) => section))].map((name, index) => ({
		id: idOf(100 + index),
		name,
		translations: {},
		sortOrder: index,
	}));
	dishes.catalog = {
		...catalog,
		sections,
		items: list.map(({ name, category, section, price, photo }, index) => ({
			...blank,
			id: idOf(1000 + index),
			name,
			sectionId: sections.find((one) => one.name === section)!.id,
			description: null,
			priceAmount: price,
			isAlcohol: section === "飲み物",
			media: [
				{
					id: idOf(20_000 + index),
					kind: "photo" as const,
					thumbnailUrl: photoOf(photo),
					imageUrl: photoOf(photo),
					video: null,
				},
			],
			servingSlots: [],
			dishCategory: DIR ? { id: `Q${100 + index}`, name: category } : categoryOf("刺身"),
			sortOrder: index,
		})),
	};
	// 送信した写真を、送信した順に表示する
	if (uploads.length > 0) dishes.pictureOf = (n) => photoOf(uploads[(n - 1) % uploads.length]!);
	return dishes;
}

/** 来店と通知の場面で使用するお客様。画面に表示する氏名は、台帳の見本の氏名（isGuest）を TEXTS で置き換えたもの */
export const GUEST = { name: "Emily Carter", email: "emily.carter@example.com", otherEmail: "emily.c@example.com" };
export const isGuest = ({ guestName }: { guestName: string | null }) => guestName?.startsWith(GUEST.name) ?? false;
/** 予約経路の名称とお客様のメールアドレスを、見本の内容に置き換える */
const named = (state: LedgerState): LedgerState => ({
	...state,
	reservations: Object.fromEntries(
		Object.entries(state.reservations).map(([id, row]) => [
			id,
			{
				...row,
				sourceMedia: row.sourceMedia && "グルメサイト（見本）",
				guestEmail: isGuest(row) ? GUEST.email : row.guestEmail,
			},
		]),
	),
});

let movable: Movable | undefined;
/**
 * 予約台帳の見本。台帳を表示するすべての場面で、同じ予約を使用する。
 * 20:00 の 6 名を T9 に配席済みとし、21:00 は、来店前の 2 組の席を移すと 6 名が入る状態にする
 */
export function sampleMovable(): Movable {
	if (movable) return movable;
	const many = named(ledgerOf("many"));
	const waiting = Object.values(many.reservations).find((row) => row.isUnassigned && row.partySize === 6)!;
	const nine = Object.values(many.tables).find((table) => table.name === "T9")!;
	const assigned = after(many, { type: "seating.assign", reservationId: waiting.id, tableIds: [nine.id], lock: false });
	if (!assigned) throw new Error("未配席の予約を T9 に配席できない");
	movable = movableLedger(
		({ proposal, partySize, minute }) => partySize === 6 && minute === 21 * 60 && proposal.moves.length === 2,
		assigned,
	);
	return movable;
}
export const sampleLedger = (): LedgerState => sampleMovable().state;

/** 分析の応答。投稿の料理名と写真を一致させる */
const POSTS = ["yakitori", "sashimi", "nabe", "motsu-nikomi", "dashimaki", "potato-salad"].map(
	(photo) => DISHES.find((dish) => dish.photo === photo)!,
);
const asPost = <T extends object>(post: T, index: number): T => {
	const { name, photo } = POSTS[index % POSTS.length]!;
	return { ...post, dishName: name, thumbnailUrl: photoOf(photo) };
};
/** 曜日ごとの増減（日曜から）に、日ごとの差を加える。同じ日付には、常に同じ値を返す */
const WEEK = [1.1, 0.68, 0.72, 0.8, 0.94, 1.36, 1.48];
const wave = (date: string): number => {
	const day = Math.round(Date.parse(`${date}T00:00:00Z`) / 86_400_000);
	return WEEK[dayOfWeek(date)]! * (0.93 + ((day * 7919) % 15) / 100);
};
const daysOf = (from: string, count: number): string[] => Array.from({ length: count }, (_, n) => addDays(from, n));
const scaled = <T extends object>(day: T, share: number, kept: readonly string[]): T =>
	Object.fromEntries(
		Object.entries(day).map(([key, value]) => [
			key,
			typeof value === "number" && !kept.includes(key) ? Math.round(value * share) : value,
		]),
	) as T;

/** 合計を、割合（%）で分ける。端数は最後に加え、合計を変えない */
function split(total: number, shares: readonly number[]): number[] {
	const parts = shares.map((share) => Math.round((total * share) / 100));
	const rest = total - parts.reduce((sum, part) => sum + part, 0);
	return parts.map((part, index) => (index === parts.length - 1 ? part + rest : part));
}
export function sampleDiscovery(sort: string | null): DiscoveryReport {
	const report = insightsData("many", "/analytics/discovery") as DiscoveryReport;
	if (report.state !== "ready") return report;
	const total = report.days.reduce((sum, day) => sum + day.impressions, 0);
	const mean = { ...report.days[0]!, date: "" };
	for (const key of Object.keys(mean) as (keyof DiscoveryDay)[]) {
		if (key === "date") continue;
		mean[key] = report.days.reduce((sum, day) => sum + day[key], 0) / report.days.length;
	}
	const dayOf = (date: string, share: number): DiscoveryDay => ({ ...scaled(mean, wave(date) * share, []), date });
	const days = total === 0 ? report.days : daysOf(report.from, 28).map((date) => dayOf(date, 1.06));
	const all = (key: keyof DiscoveryCounts) => days.reduce((sum, day) => sum + day[key], 0);
	const parts = {
		impressions: split(all("impressions"), [27, 22, 18, 14, 11, 8]),
		viewers: split(all("viewers"), [27, 22, 18, 14, 11, 8]),
		completes: split(all("completes"), [26, 24, 15, 17, 11, 7]),
		saves: split(all("saves"), [22, 26, 13, 20, 12, 7]),
		pageViews: split(all("pageViews"), [21, 25, 15, 19, 13, 7]),
		mapOpens: split(all("mapOpens"), [20, 26, 14, 20, 13, 7]),
		phoneCalls: split(all("phoneCalls"), [20, 26, 14, 20, 13, 7]),
		siteOpens: split(all("siteOpens"), [20, 26, 14, 20, 13, 7]),
		reservations: split(all("reservations"), [17, 26, 11, 21, 18, 7]),
		visits: split(all("visits"), [16, 27, 10, 22, 18, 7]),
	};
	const POSTED = ["2026-12-19", "2026-12-11", "2026-12-04", "2026-11-28", "2026-11-19", "2026-11-10"];
	const posts = report.posts.map(asPost).map((post, index): PostReport => {
		const { reservations, visits, ...counts } = parts;
		const own = Object.entries(counts).map(([key, values]) => [key, values[index]!]);
		return {
			...post,
			postedMs: Date.parse(`${POSTED[index]!}T15:00:00+09:00`),
			counts: Object.fromEntries(own) as PostReport["counts"],
			reservations: reservations[index]!,
			visits: visits[index]!,
		};
	});
	const byReservations = [...posts].sort((a, b) => b.reservations - a.reservations);
	return {
		...report,
		days,
		previous: report.compare && daysOf(report.compare.from, 28).map((date) => dayOf(date, 0.88)),
		posts: sort === "reservations" ? byReservations : posts,
	};
}
/** 日ごとの来店と予約。週間レポートと予約の分析で、同じ日付には同じ値を返す。水曜日は定休日とする */
function factsOf(date: string): DayFacts {
	const report = insightsData("many", "/analytics/reservations") as ReservationReport;
	const usual = report.days.find((day) => !day.isClosed && day.people > 60)!;
	const ago = (Date.parse(TODAY) - Date.parse(date)) / 86_400_000;
	const isClosed = isClosedOn(date);
	const day = Number(date.slice(8));
	return {
		...scaled(usual, isClosed ? 0 : wave(date) * Math.max(0.6, 1.08 - ago * 0.004), ["openSeatMinutes"]),
		...(isClosed ? { openSeatMinutes: 0 } : {}),
		noShow: !isClosed && day % 6 === 1 ? 1 : 0,
		declined: isClosed
			? 0
			: [2, 0, 0, 0, 1, 3, 4][dayOfWeek(date)]! + (day % 11 === 0 ? 2 : 0) - (day % 2 && dayOfWeek(date) > 3 ? 1 : 0),
		isClosed,
		date,
	};
}
const sumOf = (days: readonly DayFacts[], key: "people" | "declined"): number =>
	days.reduce((sum, day) => sum + day[key], 0);
/** 内訳の合計を、期間の合計に合わせる */
function fitted(rows: readonly Breakdown[], days: readonly DayFacts[], previous: readonly DayFacts[]): Breakdown[] {
	const total = (of: readonly (VisitCounts | null)[]) => of.reduce((sum, row) => sum + (row?.people ?? 0), 0);
	const now = sumOf(days, "people") / Math.max(1, total(rows.map(({ current }) => current)));
	const before = sumOf(previous, "people") / Math.max(1, total(rows.map((row) => row.previous)));
	return rows.map((row) => ({
		key: row.key,
		current: scaled(row.current, now, []),
		previous: row.previous && scaled(row.previous, before, []),
	}));
}
const HOURS: readonly (readonly [number, number])[] = [
	[17, 0.12],
	[18, 0.21],
	[19, 0.27],
	[20, 0.22],
	[21, 0.13],
	[22, 0.05],
];
/** 曜日と時間帯ごとの数。営業時間の割合で、日ごとの合計を分ける */
const slotsOf = (days: readonly DayFacts[], key: "people" | "declined"): SlotCount[] =>
	GROUPS.flatMap((_, weekday) => {
		const total = sumOf(
			days.filter(({ date }) => dayOfWeek(date) === weekday),
			key,
		);
		return HOURS.map(([hour, share]) => {
			const count = Math.round(total * share);
			return key === "people"
				? { dayOfWeek: weekday, hour, people: count, groups: Math.round(count / 3) }
				: { dayOfWeek: weekday, hour, people: count * 3, groups: count };
		});
	});
const USUAL_PEOPLE = [104, 78, 98, 62, 70, 32, 0];
/** 今後 7 日間の予約。ホームと週間レポートで、同じ数を表示する */
const upcomingOf = <Day extends { date: string }>(days: readonly Day[]) =>
	days.map((day, index) => {
		const { count, covers } = bookedOn(day.date);
		return { ...day, people: covers, groups: count, isClosed: count === 0, usualPeople: USUAL_PEOPLE[index]! };
	});

export function sampleWeek(): WeekReport {
	const report = insightsData("many", "/analytics/week") as WeekReport;
	const days = report.days.map(({ date }) => factsOf(date));
	const previous = (report.previous ?? []).map(({ date }) => factsOf(date));
	const upcoming = upcomingOf(report.upcoming);
	const weak = upcoming[4]!;
	return {
		...report,
		days,
		previous,
		channels: fitted(report.channels, days, previous),
		upcoming,
		dishes: report.dishes!.map(asPost),
		actions: report.actions.map((action) =>
			action.kind === "fill_day"
				? { ...action, date: weak.date, people: weak.people, usualPeople: weak.usualPeople }
				: action.kind === "add_seats"
					? { ...action, groups: sumOf(days, "declined"), peakGroups: 2 }
					: action,
		),
	};
}
export function sampleReservations(from: string, to: string): ReservationReport {
	const report = insightsData("many", "/analytics/reservations") as ReservationReport;
	const count = (Date.parse(to) - Date.parse(from)) / 86_400_000 + 1;
	const compare = { from: addDays(from, -count), to: addDays(from, -1) };
	const days = daysOf(from, count).map(factsOf);
	const previous = daysOf(compare.from, count).map(factsOf);
	const [declined, declinedBefore] = [sumOf(days, "declined"), sumOf(previous, "declined")];
	const seatingDays = days.map((day) => ({
		date: day.date,
		declined: day.declined,
		moved: day.isClosed
			? 0
			: [1, 0, 0, 0, 1, 2, 2][dayOfWeek(day.date)]! + (Number(day.date.slice(8)) % 9 === 0 ? 2 : 0),
	}));
	const moved = seatingDays.reduce((sum, day) => sum + day.moved, 0);
	const partsOf = (key: keyof ReservationReport["breakdowns"]) => {
		const rows = report.breakdowns[key];
		return fitted(key === "day_of_week" ? rows.filter((row) => row.key !== "3") : rows, days, previous);
	};
	const partOf = (total: number) => Math.round(total * 0.2);
	return {
		...report,
		from,
		to,
		days,
		compare,
		previous,
		breakdowns: {
			source: partsOf("source"),
			day_of_week: partsOf("day_of_week"),
			hour: partsOf("hour"),
			party_size: partsOf("party_size"),
			lead_time: partsOf("lead_time"),
			guest: partsOf("guest"),
		},
		slots: slotsOf(days, "people"),
		openDays: GROUPS.map((_, weekday) => days.filter((day) => !day.isClosed && dayOfWeek(day.date) === weekday).length),
		openHours: GROUPS.map((groups) => (groups === 0 ? [] : HOURS.map(([hour]) => hour))),
		declined: {
			...report.declined,
			groups: declined,
			people: declined * 3,
			recovered: Math.round(declined / 4),
			reasons: [
				{
					reason: "full",
					groups: declined - partOf(declined),
					previousGroups: declinedBefore - partOf(declinedBefore),
				},
				{ reason: "no_table_for_party", groups: partOf(declined), previousGroups: partOf(declinedBefore) },
			],
			slots: slotsOf(days, "declined"),
			previousGroups: declinedBefore,
		},
		moved: {
			groups: moved,
			people: Math.round(moved * 3.4),
			confirmed: Math.round(moved * 0.3),
			previousGroups: Math.round(moved * 0.8),
		},
		seatingDays,
	};
}
export function sampleCoupons(): CouponList {
	const list = insightsData("many", "/coupons") as CouponList;
	const titles = [
		"だし巻き卵1皿無料",
		"初めてのご予約で会計10%割引",
		"お会計1,000円割引",
		"忘年会のご予約で会計10%割引",
	];
	const uses = [
		{ reservedCount: 6, usedCount: 42 },
		{ reservedCount: 0, usedCount: 0 },
		{ reservedCount: 0, usedCount: 17 },
		{ reservedCount: 0, usedCount: 38 },
	];
	return {
		...list,
		coupons: list.coupons.map((coupon, index) => ({ ...coupon, title: titles[index]!, ...uses[index] })),
	};
}

/** 席数の入力から作成される、卓と配置図 */
export function floorFrom(counts: SeatCounts): StoreFloor {
	const plan = planFloor(counts);
	const areaId = idOf(100);
	const idOfTable = (name: string) => idOf(120 + plan.tables.findIndex((table) => table.name === name));
	return {
		revision: "r1",
		areas: [{ id: areaId, name: "メインエリア", width: plan.width, height: plan.height, decorations: [] }],
		seatTypes: plan.seatTypes.map((type, index) => ({
			id: idOf(110 + index),
			...type,
			isWebVisible: true,
			isSmoking: false,
		})),
		tables: plan.tables.map(({ kind, ...table }) => ({
			...table,
			id: idOfTable(table.name),
			areaId,
			seatTypeId: idOf(110 + plan.seatTypes.findIndex((type) => type.kind === kind)),
			earlyMinParty: null,
			isWebSellable: true,
			isActive: true,
			rotation: 0,
		})),
		groups: plan.groups.map(({ tableNames, ...group }, index) => ({
			id: idOf(150 + index),
			name: tableNames.join("+"),
			tableIds: tableNames.map(idOfTable),
			...group,
		})),
		upcoming: {},
	};
}

/** 登録を始めた利用者。アカウントの作成から、店舗の登録、初期設定までを続けて操作できる */
export async function openNewOwner(page: Page, { isSignedIn }: { isSignedIn: boolean }): Promise<void> {
	const sample = new FakeStore({}).me();
	const done = new Set<SetupStep>();
	let store: Me["stores"][number] | null = null;
	let floor: StoreFloor | undefined;
	const address = "東京都見本区見本町 1-2-3";
	const setup = (): SetupStatus => ({
		store: { id: store?.id ?? STORE_ID, name: store?.name ?? "", address, isDemo: false, hasRestaurant: true },
		steps: SETUP_STEPS.map((step) => ({ step, state: done.has(step) ? "done" : "todo" })),
		next: SETUP_STEPS.find((step) => !done.has(step)) ?? null,
		publish: {
			isPublished: false,
			canPublish: false,
			checks: PUBLISH_CHECKS.map((check) => ({ check, isOk: false })),
		},
		firstOpening: null,
		contacts: [],
		trial: null,
		businessType: null,
	});
	await openSetup(page, {
		kind: "bare",
		answers: {
			get "GET /setup"() {
				return setup();
			},
			get "GET /floor"() {
				return floor;
			},
		},
	});
	if (!isSignedIn) {
		await page.addInitScript(() => {
			if (sessionStorage.getItem("has-signed-up")) return;
			sessionStorage.setItem("has-signed-up", "1");
			for (const key of ["nb-business-auth", "nb-business-dev-token"]) localStorage.removeItem(key);
		});
	}
	await page.route("**/v1/business/**", async (route) => {
		const request = route.request();
		const url = new URL(request.url());
		const ok = (data: unknown) => route.fulfill({ json: { success: true, data } });
		const key = `${request.method()} ${url.pathname.replace("/v1/business", "")}`;
		if (key === "GET /me") return ok({ ...sample, organizations: [], stores: store ? [store] : [] } satisfies Me);
		if (key === "GET /store-candidates") {
			const base = { hasPhone: true, isVerifiedByOther: false };
			return ok([
				{ id: idOf(21), name: STORE_NAME, address, ...base },
				{ id: idOf(22), name: "炭火焼鳥 灯り 見本駅前店", address: "東京都見本区見本町 4-5-6", ...base },
			]);
		}
		if (key === "POST /organizations") return ok(null);
		if (/^POST \/organizations\/[^/]+\/stores$/.test(key)) {
			const { id } = request.postDataJSON() as { id: string };
			store = { ...sample.stores[0]!, id, name: STORE_NAME, status: "unverified" };
			return ok(null);
		}
		if (!store || !url.pathname.includes(store.id)) return route.fallback();
		if (key.endsWith("/hours") && request.method() === "PUT") done.add("hours");
		if (key.endsWith("/setup/seats")) {
			floor = floorFrom(request.postDataJSON() as SeatCounts);
			done.add("seats");
		}
		// 見本の応答は、決まった ID の店舗だけに用意されている
		return route.fallback({ url: request.url().replace(store.id, STORE_ID) });
	});
}

/** 画面・台帳・お客様の予約ページで、同じ店舗名と、一般的な長さの氏名を表示する */
export const STORE_NAME = "炭火焼鳥 灯り 見本町本店";
const TEXTS: readonly (readonly [string, string])[] = [
	["炭火焼鳥と土鍋ごはん 灯り 三軒茶屋駅前本店 別館", STORE_NAME],
	["炭火焼鳥と土鍋ごはん 灯り 三軒茶屋駅前本店", STORE_NAME],
	["東京都世田谷区太子堂 4-0-0 見本ビルディング三軒茶屋 地下1階 奥", "東京都見本区見本町 1-2-3"],
	["Maximiliana von Habsburg-Lothringen", "高瀬 直人"],
	["Maximiliana Habsburg-Lothringen（ホール・週末だけ）", "高瀬 直人"],
	["Bartholomew Featherstonehaugh", "藤巻 健"],
	["maximiliana.von.habsburg-lothringen.kitchen@example.com", "takase@example.com"],
	["bartholomew.featherstonehaugh.part-time@example.com", "fujimaki@example.com"],
	["Lothringen International Hospitality Holdings GmbH, Tokyo Branch", "見本商事"],
	["akari-sangenjaya-ekimae-honten.example.com/shop/information/index.html", "akari.example.com"],
	["akari-sangenjaya-ekimae-honten", "akari"],
	["sangenjaya-ekimae-honten-yoyaku@example.com", "yoyaku@example.com"],
	["akari-sangenjaya", "akari"],
	["+81312345678", "+81300000000"],
	["practice-invitation-token", "sample-invitation"],
	["Emily Carter-Montgomery", "Emily Carter"],
	["María Fernanda González Rodríguez", "佐野 真理"],
	[
		"19:30 の団体のお客様に、えび・かにアレルギーの方が 2 名いらっしゃいます。前菜は別皿で提供し、揚げ油も分けてください。担当は高橋です。",
		"18:30 の清水 由美 様（4名・G2）は、えび・かにアレルギーです。前菜は別皿で提供し、揚げ油も分けてください。担当は高橋です。",
	],
	["みなと商事株式会社 第二営業部 忘年会幹事 長谷川", "みなと商事 長谷川"],
	["旬の魚と季節野菜をたっぷり使った、料理長おまかせのお祝いコース（乾杯の飲み物つき）", "季節のおまかせ 8品コース"],
];
const GUESTS = "佐伯 直美,小松 隆,原田 京子,平野 誠,大西 由紀,河野 拓真,菊地 麻衣,水谷 聡".split(",");
const PLACEHOLDER = "data:image/svg+xml";
const SHOP_PHOTOS: Readonly<Record<string, string>> = {
	exterior: "s-izakaya-out",
	interior: "s-izakaya-in",
	staff: "b-hands",
};

/** 試験の見本の応答を、動画の見本に置き換える。試験の見本そのものは変更しない */
function toSample(value: unknown): unknown {
	let next = 0;
	const walk = (item: unknown, photo?: string): unknown => {
		if (typeof item === "string") {
			if (item.startsWith(PLACEHOLDER)) return photoOf(photo ?? DISHES[next++ % DISHES.length]!.photo);
			const guest = /^見本 (\d+)$/.exec(item);
			if (guest) return GUESTS[Number(guest[1]) % GUESTS.length];
			return TEXTS.reduce((text, [from, to]) => text.replaceAll(from, to), item);
		}
		if (Array.isArray(item)) return item.map((one) => walk(one, photo));
		if (item === null || typeof item !== "object") return item;
		const row = item as Record<string, unknown>;
		const patch: Record<string, unknown> = {};
		let own = photo;
		if (typeof row.dishName === "string" && "thumbnailUrl" in row) {
			const known = DISHES.find((dish) => dish.name === row.dishName);
			const dish = known ?? DISHES[next++ % DISHES.length]!;
			own = dish.photo;
			Object.assign(patch, { dishName: dish.name, thumbnailUrl: row.thumbnailUrl && photoOf(dish.photo) });
		}
		if (typeof row.kind === "string" && "image" in row) own = SHOP_PHOTOS[row.kind] ?? own;
		// 通知の送信の設定が済んでいる状態
		if (row.isPractice === true) patch.isPractice = false;
		if (row.isMock === true) patch.isMock = false;
		if (row.delivery === "practice") patch.delivery = "sent";
		// 個人情報の削除の依頼は、顧客情報の確認の説明に関係しない
		if (row.eraseRequest) patch.eraseRequest = null;
		// 日本人の氏名に置き換えた予約に、外国語の案内を残さない
		if (row.guestName === "María Fernanda González Rodríguez") patch.guestLanguage = "ja";
		// オーナーの移譲の途中の案内は、招待と権限の説明に関係しない
		if (row.transfer && typeof row.transfer === "object") patch.transfer = null;
		return Object.fromEntries(Object.entries({ ...row, ...patch }).map(([key, one]) => [key, walk(one, own)]));
	};
	return walk(value);
}
/** 曜日（日曜から）と、本日までの日数から決まる予約の組数。ホームと 2 つのカレンダーで、同じ数を表示する */
const GROUPS = [24, 12, 15, 0, 20, 28, 34];
const isClosedOn = (date: string) => dayOfWeek(date) === 3 || (date >= "2026-12-31" && date <= "2027-01-03");
export function bookedOn(date: string): { count: number; covers: number } {
	// 本日は、予約台帳の見本と同じ数にする
	if (date === TODAY) return { count: 34, covers: 108 };
	const ahead = Math.max(0, (Date.parse(date) - Date.parse(TODAY)) / 86_400_000 - 2);
	const spread = date < TODAY ? ((Number(date.slice(8)) * 7) % 6) - 3 : 0;
	const count = isClosedOn(date) ? 0 : Math.round(GROUPS[dayOfWeek(date)]! * 0.93 ** ahead) + spread;
	return { count, covers: count * 3 };
}
function sampleHome(home: StoreHome): StoreHome {
	return {
		...home,
		upcoming: upcomingOf(home.upcoming),
		discovery: {
			impressions: 12_480,
			pageViews: 861,
			previousImpressions: 11_320,
			days: [1540, 1210, 1280, 1460, 1730, 2540, 2720],
		},
	};
}
function sampleCalendar({ days }: LedgerCalendar): LedgerCalendar {
	const today = days.find(({ date }) => date === TODAY);
	if (!today) return { days };
	return {
		days: days.map((day) => {
			if (day.date === TODAY) return day;
			const { count, covers } = bookedOn(day.date);
			const isPast = day.date < TODAY;
			const freeTables = Math.max(0, Math.round(today.tables * (1 - count / 36)));
			return {
				...day,
				groups: count,
				covers,
				walkIns: isPast && count > 0 ? { groups: 2 + (count % 4), covers: 5 + (count % 7) } : { groups: 0, covers: 0 },
				unassigned: 0,
				tables: today.tables,
				periods: isClosedOn(day.date)
					? []
					: today.periods.map((period) => ({ ...period, groups: count, covers, freeTables, freeSeats: 0 })),
			};
		}),
	};
}
/** 常連のお客様の来店。履歴・来店回数・最終来店日・利用金額を一致させる（来店 12 回のうち 4 回は移行前の記録） */
const BILLS: Readonly<Record<string, number>> = {
	"2026-12-01": 13_800,
	"2026-11-08": 11_200,
	"2026-10-16": 12_600,
	"2026-08-31": 10_900,
	"2026-08-08": 14_300,
	"2026-07-16": 11_700,
	"2026-06-23": 12_100,
	"2026-05-31": 11_800,
};
const CANCELLED_ON = "2026-09-22";
/** 予約台帳の見本にもある、常連のお客様 */
const GUEST_NAME = "清水 由美";
const GUEST_PHONE = "0002";
const eveningOf = (date: string) => Date.parse(`${date}T18:00:00+09:00`);
function sampleVisits({ items, ...page }: GuestVisits): GuestVisits {
	const [coming, base] = items;
	if (!coming || !base) return { items, ...page };
	// 本日の予約は、予約台帳の見本と同じ内容にする
	const { reservations, seats, tables, courseLines } = sampleLedger();
	const today = Object.values(reservations).find((row) => row.guestName === GUEST_NAME)!;
	const past = [...Object.keys(BILLS), CANCELLED_ON].sort().reverse();
	return {
		...page,
		items: [
			{
				...coming,
				startMs: today.startMs,
				partySize: today.partySize,
				status: today.status,
				source: today.source,
				tables: (seats[today.id] ?? []).map(({ tableId }) => tables[tableId]!.name),
				courses: (courseLines[today.id] ?? []).map(({ name }) => name),
				occasion: today.occasion,
				guestRequest: today.guestRequest,
			},
			...past.map((date, index): GuestVisit => {
				const bill = BILLS[date];
				return {
					...base,
					reservationId: idOf(700 + index),
					code: `VST${700 + index}`,
					serviceDate: date,
					startMs: eveningOf(date),
					status: bill === undefined ? "cancelled" : "left",
					tables: index % 4 === 2 ? ["個室B"] : ["T2"],
					courses: index % 3 === 1 ? [] : ["季節のおまかせコース"],
					bill: bill === undefined ? null : { amount: bill, currency: "JPY" },
				};
			}),
		],
	};
}
function sampleGuest(guest: GuestDetail): GuestDetail {
	const bills = Object.values(BILLS);
	return {
		...guest,
		visitCount: bills.length + guest.importedVisitCount,
		phoneLast4: GUEST_PHONE,
		contact: { ...guest.contact, phoneLast4: GUEST_PHONE },
		noShowCount: 0,
		cancelCount: 1,
		usual: { ...guest.usual, tables: ["T2", "個室B"] },
		lastVisitMs: eveningOf("2026-12-01"),
		spend: { amount: bills.reduce((sum, bill) => sum + bill, 0), currency: "JPY", visits: bills.length },
		// 電話番号が一致する顧客として表示するため、末尾をそろえる
		duplicates: guest.duplicates.map((row) => ({ ...row, phoneLast4: GUEST_PHONE })),
	};
}
function sampleCard(card: GuestCard): GuestCard {
	if (card.id === GUEST_ID) return { ...card, phoneLast4: GUEST_PHONE, lastVisitMs: eveningOf("2026-12-01") };
	return card.lastVisitMs !== null && card.visitCount === 0 ? { ...card, visitCount: 1 } : card;
}
/** 当日の日報。19:10 までの来店と、前週の同じ曜日の実績 */
function sampleDayReport(report: DayReport): DayReport {
	if (!report.previous) return report;
	const people = 64;
	const facts: DayFacts = { ...scaled(report.facts, people / report.facts.people, ["openSeatMinutes"]), declined: 0 };
	const previous = factsOf(report.previous.date);
	const hours = HOURS.map(([hour, share], index): Breakdown => {
		const row = report.hours[0]!;
		const now = [14, 32, 18][index] ?? 0;
		return {
			key: String(hour),
			current: scaled(row.current, now / row.current.people, []),
			previous: scaled(row.current, (previous.people * share) / row.current.people, []),
		};
	});
	const next = bookedOn(report.next.date);
	const shares = [0.18, 0.24, 0.31, 0.27];
	return {
		...report,
		facts,
		previous,
		hours,
		channels: fitted(report.channels, [facts], [previous]),
		guests: fitted(report.guests, [facts], [previous]),
		stay: { averageMinutes: 104, groups: 12 },
		courses: [
			{ name: "季節のおまかせコース", quantity: 14, groups: 5 },
			{ name: "飲み放題つき宴会コース", quantity: 8, groups: 1 },
		],
		next: {
			...report.next,
			groups: next.count,
			people: next.covers,
			hours: shares.map((share, index) => ({
				hour: 17 + index,
				groups: Math.round(next.count * share),
				people: Math.round(next.covers * share),
			})),
		},
	};
}
function answerFor(url: URL, data: unknown): unknown {
	const { pathname, searchParams } = url;
	if (pathname.endsWith("/booking/calendar")) {
		// 予約ページの休業日を、店舗の定休日（水曜日）に合わせる
		const { days } = data as GuestCalendar;
		return {
			days: days.map(({ date, state }) => ({
				date,
				state: isClosedOn(date) ? "closed" : state === "closed" ? "available" : state,
			})),
		};
	}
	if (!pathname.startsWith("/v1/business/")) return toSample(data);
	if (pathname.endsWith("/analytics/week")) return sampleWeek();
	if (pathname.endsWith("/analytics/discovery")) return sampleDiscovery(searchParams.get("sort"));
	if (pathname.endsWith("/analytics/reservations")) {
		return sampleReservations(searchParams.get("from")!, searchParams.get("to")!);
	}
	if (pathname.endsWith("/analytics/day")) return toSample(sampleDayReport(data as DayReport));
	if (pathname.endsWith("/calendar")) return sampleCalendar(data as LedgerCalendar);
	if (pathname.endsWith("/special-days")) {
		const calendar = data as StoreCalendar;
		return {
			...calendar,
			days: calendar.days.map((day) => ({ ...day, reservations: bookedOn(day.date) })),
		};
	}
	if (pathname.endsWith(`/guests/${GUEST_ID}/visits`)) return toSample(sampleVisits(data as GuestVisits));
	if (pathname.endsWith(`/guests/${GUEST_ID}`)) return toSample(sampleGuest(data as GuestDetail));
	if (pathname.endsWith("/guests")) {
		const list = data as GuestList;
		return toSample({ ...list, items: list.items.map(sampleCard) });
	}
	if (pathname.endsWith("/home")) return toSample(sampleHome(data as StoreHome));
	if (pathname.endsWith("/coupons")) {
		// 場面の中で登録したクーポンは、一覧に残す
		const isSample = (data as CouponList).coupons.some(({ title }) => title === sampleCoupons().coupons[0]!.title);
		return isSample ? data : toSample(sampleCoupons());
	}
	return toSample(data);
}
/** 画面を開く前に呼び出す。この後に登録した模擬の応答を、すべて動画の見本に置き換えて返す */
export function useSampleData(page: Page): void {
	const register = page.route.bind(page);
	page.route = (url, handler, options) =>
		register(
			url,
			(route, request) => {
				const fulfill: Route["fulfill"] = (answer) => {
					const body = answer?.json as { success?: boolean; data?: unknown } | undefined;
					if (!body?.success) return route.fulfill(answer);
					const isRead = request.method() === "GET";
					const data = isRead ? answerFor(new URL(request.url()), body.data) : toSample(body.data);
					return route.fulfill({ ...answer, json: { ...body, data } });
				};
				const sampled = new Proxy(route, {
					get: (target, key) => {
						if (key === "fulfill") return fulfill;
						const value = Reflect.get(target, key) as unknown;
						return typeof value === "function" ? value.bind(target) : value;
					},
				});
				return handler(sampled, request);
			},
			options,
		);
}
