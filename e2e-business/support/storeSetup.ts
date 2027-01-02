import type { Page } from "@playwright/test";
import type { Me } from "@shared/contracts/identity";
import {
	AMENITIES,
	PAGE_ITEMS,
	type ChangeRequestReview,
	type DisputeReview,
	type ReceptionPreview,
	type ReviewStore,
	type SetupStatus,
	type StoreCalendar,
	type StoreFloor,
	type StoreHours,
	type StoreLinks,
	type StorePage,
	type StoreReception,
	type VerificationReview,
	type VerificationState,
} from "@shared/contracts/stores";
import { SERVING_SLOTS, type ServingSlot } from "@shared/domain/menu";
import { BUSINESS_PERMISSIONS, type BusinessPermission } from "@shared/domain/permissions";
import { addDays } from "@shared/domain/serviceDate";
import { PUBLISH_CHECKS, SETUP_STEPS } from "@shared/domain/storeSetup";
import { openStore, STORE_ID } from "./store";
import { TODAY } from "./test";

/**
 * 店舗の登録と設定・運営の審査の API の代わり。`openStore` のあとに重ねる。
 * full = すべて登録済みで名前の長い店舗、bare = 作成した直後で何も登録していない店舗。
 * 書き込みは受け取るだけで中身は変えない（中身の正しさは api の結合テストが本物の DB で見ている）。
 * メニュー全体の提供の停止だけは、停止した後の表示を確認するため、状態を保持する。
 */
export type SetupKind = "full" | "bare";
type Options = {
	kind?: SetupKind;
	permissions?: readonly BusinessPermission[];
	isBroken?: boolean;
	isOperator?: boolean;
	/** 閉店の届け出が承認された店舗 */
	isClosed?: boolean;
	theme?: "light" | "dark";
	/** 書き込みの答えを差し替える。鍵は `PUT /hours` の形 */
	answers?: Readonly<Record<string, unknown>>;
	/** 書き込みを断る。鍵は `PUT /hours` の形、値はエラーの番号 */
	refuse?: Readonly<Record<string, string>>;
};
export type Sent = { method: string; path: string; body: unknown };

const NAME = "炭火焼鳥と土鍋ごはん 灯り 三軒茶屋駅前本店";
const ADDRESS = "東京都世田谷区太子堂 4-0-0 見本ビルディング三軒茶屋 地下1階 奥";
const PHONE = "+81300000021";
const URL_LONG = "https://akari-sangenjaya-ekimae-honten.example.com/shop/information/index.html";
const NOW = Date.parse(`${TODAY}T18:00:00+09:00`);
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ago = (days: number) => new Date(NOW - days * 86_400_000).toISOString();

const setupOf = (kind: SetupKind): SetupStatus => {
	const isFull = kind === "full";
	return {
		store: { id: STORE_ID, name: NAME, address: ADDRESS, isDemo: false, hasRestaurant: true },
		steps: SETUP_STEPS.map((step) => ({ step, state: isFull ? "done" : "todo" })),
		next: isFull ? null : SETUP_STEPS[0],
		publish: {
			isPublished: false,
			canPublish: isFull,
			checks: PUBLISH_CHECKS.map((check) => ({ check, isOk: isFull })),
		},
		firstOpening: isFull ? { serviceDate: TODAY, minute: 1110 } : null,
		contacts: isFull
			? [
					{ id: id(1), email: "sangenjaya-ekimae-honten-yoyaku@example.com", isVerified: true, isMine: false },
					{ id: id(2), email: "owner@example.com", isVerified: false, isMine: true },
				]
			: [],
		trial: isFull
			? { id: id(3), serviceDate: TODAY, startMs: NOW + 3_600_000, partySize: 2, tableNames: ["A1"] }
			: null,
		businessType: isFull ? "izakaya" : null,
	};
};
const pageOf = (kind: SetupKind): StorePage => {
	const isFull = kind === "full";
	const text = (value: string) => (isFull ? value : null);
	return {
		basic: {
			lockNo: 3,
			displayName: text(NAME),
			nameKana: text("スミビヤキトリトドナベゴハン アカリ サンゲンジャヤエキマエホンテン"),
			shortName: text("三茶本店"),
			nameEn: text("Akari Charcoal Yakitori & Clay Pot Rice, Sangenjaya Station Main Store"),
			headline: text("朝びきの鶏を、紀州の炭で。締めは一組ずつ炊く土鍋ごはん。"),
			description: text("店主が毎朝選ぶ鶏を、注文が入ってから串に打ちます。".repeat(8)),
			accessNote: text("駅の南口を出て右へ。1 階が花屋のビルの、奥の階段を下りてください。"),
			phone: text(PHONE),
			website: text(URL_LONG),
			paymentMethods: isFull ? ["cash", "credit_card", "qr_payment"] : [],
			amenities: isFull ? AMENITIES.slice(0, 9) : [],
			hasPrivateRoom: isFull || null,
			canPrivateHire: isFull || null,
			hasParking: isFull ? false : null,
			welcomesChildren: isFull || null,
			smoking: isFull ? "none" : null,
			budgetLunchAmount: isFull ? 1200 : null,
			budgetDinnerAmount: isFull ? 5500 : null,
		},
		master: {
			name: NAME,
			address: ADDRESS,
			latitude: 35.643,
			longitude: 139.671,
			lockedFields: isFull ? ["name", "address"] : [],
		},
		links: [
			{ kind: "phone", value: PHONE, source: isFull ? "owner" : "import", fetchedAt: ago(20), isHidden: false },
			{ kind: "website", value: URL_LONG, source: "import", fetchedAt: ago(400), isHidden: isFull },
		],
		isPublic: isFull,
		isPublished: isFull,
		pausedSlots: [],
		isVerified: isFull,
		isDemo: false,
		disputeRespondBy: null,
		publicPath: `/restaurant/${id(21)}`,
		items: PAGE_ITEMS.map((item, index) => ({ item, isDone: isFull ? index < 8 : item === "phone" })),
		updatedAt: isFull ? ago(2) : null,
		infoConfirmedAt: isFull ? ago(2) : null,
		requests: isFull
			? [
					{
						id: id(30),
						kind: "location",
						status: "pending",
						before: { address: ADDRESS },
						after: { address: "東京都世田谷区三軒茶屋 1-0-0" },
						reason: "移転",
						rejectCode: null,
						createdAt: ago(1),
					},
				]
			: [],
	};
};
const hoursOf = (kind: SetupKind): StoreHours => {
	const lunch = { openMinute: 690, closeMinute: 870 };
	const dinner = { openMinute: 1020, closeMinute: 1500 };
	const isFull = kind === "full";
	return {
		revision: "r1",
		week: Array.from({ length: 7 }, (_, day) => (!isFull || day === 3 ? [] : day === 0 ? [dinner] : [lunch, dinner])),
		lastOrderFoodMinutes: isFull ? 60 : null,
		lastOrderDrinkMinutes: isFull ? 30 : null,
		holidayRule: "as_sunday",
		isReceptionSame: true,
		lastEntryMinutesBefore: 90,
		periods: [],
		source: isFull ? "owner" : "none",
		fetchedAt: isFull ? ago(2) : null,
		isPublic: isFull,
		timeZone: "Asia/Tokyo",
	};
};
export const calendarOf = (kind: SetupKind, from: string, to: string): StoreCalendar => {
	const isFull = kind === "full";
	const newYear = [7, 8, 9, 10].map((days) => addDays(TODAY, days));
	const days: StoreCalendar["days"][number][] = [];
	for (let date = from; date <= to; date = addDays(date, 1)) {
		const isClosed = isFull && (newYear.includes(date) || new Date(`${date}T00:00Z`).getUTCDay() === 3);
		days.push({
			date,
			holidayName: date.endsWith("-01-01") ? "元日" : null,
			hours: !isFull || isClosed ? [] : [{ openMinute: 1020, closeMinute: 1500 }],
			isChanged: newYear.includes(date),
			reservations: isFull && !isClosed ? { count: 28, covers: 112 } : { count: 0, covers: 0 },
		});
	}
	return {
		today: TODAY,
		holidayRule: "as_sunday",
		days,
		entries: isFull
			? newYear.map((serviceDate, index) => ({
					id: id(40 + index),
					seriesId: id(40),
					serviceDate,
					kind: "closed" as const,
					startMinute: null,
					endMinute: null,
					seatTypeId: null,
					note: "年末年始",
					publicNote: "年末年始のため、お休みをいただきます。年始は 1 月 4 日の夕方から営業します。",
				}))
			: [],
	};
};
const receptionOf = (kind: SetupKind): StoreReception => ({
	revision: "r1",
	webEnabled: kind === "full",
	webConfirmMode: "instant",
	requestExpireHours: 24,
	webMinParty: 1,
	webMaxParty: 8,
	webLeadMinutes: 120,
	webMaxDaysAhead: 60,
	webChangeDeadlineMinutes: 1440,
	slotMinutes: 30,
	defaultDurationMinutes: 120,
	turnoverMinutes: 15,
	durations:
		kind === "full"
			? [
					{ minParty: 1, maxParty: 4, durationMinutes: 120, shortMinutes: 90 },
					{ minParty: 5, maxParty: 99, durationMinutes: 150, shortMinutes: null },
				]
			: [],
	arrivalMaxGroups: kind === "full" ? 4 : null,
	arrivalMaxCovers: null,
	concurrentMaxCovers: null,
	waitlistEnabled: true,
	freezeMinutesBeforeOpen: 120,
	cancelPolicyText: kind === "full" ? "人数の変更は、前日の 21 時までにお電話ください。" : null,
	guestNotePrompt: null,
	webPausedUntilMs: null,
	isVerified: kind === "full",
});
const previewOf = (): ReceptionPreview => ({
	days: [addDays(TODAY, 1), addDays(TODAY, 2)].map((serviceDate) => ({
		serviceDate,
		partySize: 2,
		before: [1020, 1050, 1080, 1110, 1140, 1170, 1200, 1230, 1260, 1290, 1320],
		after: [1050, 1080, 1110, 1140, 1170, 1200, 1230, 1260, 1290, 1320, 1350],
	})),
});
export const floorOf = (kind: SetupKind): StoreFloor => {
	const areas = [
		{ id: id(100), name: "1階 カウンターとテーブル", width: 1200, height: 800, decorations: [] },
		{ id: id(101), name: "2階 お座敷", width: 1200, height: 800, decorations: [] },
	];
	const seatTypes = [
		{ id: id(110), name: "テーブル", kind: "table" as const, isWebVisible: true, isSmoking: false },
		{
			id: id(111),
			name: "掘りごたつの完全個室（6 名様まで）",
			kind: "private_room" as const,
			isWebVisible: true,
			isSmoking: true,
		},
	];
	if (kind === "bare") return { revision: "r1", areas: [], seatTypes: [], tables: [], groups: [], upcoming: {} };
	const tables = Array.from({ length: 14 }, (_, index) => ({
		id: id(120 + index),
		areaId: areas[index < 12 ? 0 : 1]!.id,
		seatTypeId: seatTypes[index < 12 ? 0 : 1]!.id,
		name: index === 0 ? "窓ぎわのテーブル 1 番" : `T${index + 1}`,
		minParty: 1,
		maxParty: index % 3 === 0 ? 2 : 4,
		earlyMinParty: null,
		priority: 100,
		isShared: false,
		isWebSellable: index !== 3,
		isActive: true,
		posX: 60 + (index % 4) * 260,
		posY: 60 + Math.floor((index % 12) / 4) * 220,
		width: index % 3 === 0 ? 120 : 180,
		height: 120,
		rotation: 0,
		shape: index % 5 === 0 ? ("round" as const) : ("rect" as const),
	}));
	return {
		revision: "r1",
		areas,
		seatTypes,
		tables,
		groups: [{ id: id(150), name: "窓ぎわをつなぐ", tableIds: [id(120), id(121)], minParty: 5, maxParty: 6 }],
		upcoming: { [id(121)]: 3 },
	};
};
const verificationOf = (kind: SetupKind): VerificationState => ({
	status: kind === "full" ? "verified" : "unverified",
	verifiedAt: kind === "full" ? ago(10) : null,
	methods: [
		// 電話による本人確認は、発信の設定が無い環境では API が返さない
		{ method: "website", isAvailable: true, reason: null, phoneTail: null, websiteUrl: URL_LONG, isMock: false },
		{ method: "document", isAvailable: true, reason: null, phoneTail: null, websiteUrl: null, isMock: false },
	],
	current: null,
	codeRequestsLeft: 3,
	dispute: null,
	newRestaurant: null,
});
/** 確認済みの店舗に、別の会社から登録の申請が出ている */
export const disputed: VerificationState = {
	...verificationOf("full"),
	dispute: {
		side: "current",
		status: "open",
		respondBy: new Date(NOW + 5 * 86_400_000).toISOString(),
		documentSentAt: null,
	},
};
/** 別の会社が先に登録していた店舗。運営の判断を待つ間、書類の提出のみができる */
export const claiming: VerificationState = {
	...verificationOf("bare"),
	status: "pending",
	dispute: { ...disputed.dispute!, side: "claimant" },
};
export const waitingCode: VerificationState = {
	...verificationOf("bare"),
	status: "pending",
	codeRequestsLeft: 2,
	current: {
		id: id(60),
		method: "phone_call",
		status: "waiting_code",
		createdAt: new Date(NOW).toISOString(),
		codeExpiresAt: new Date(NOW + 10 * 60_000).toISOString(),
		attemptsLeft: 5,
		rejectCode: null,
		websiteMark: null,
		websiteUrl: null,
		mockCode: "402913",
	},
};
const linksOf = (kind: SetupKind): StoreLinks => ({
	slug: kind === "full" ? "akari-sangenjaya-ekimae-honten" : null,
	suggestedSlug: "akari-sangenjaya",
	isPublished: kind === "full",
	restaurantId: id(21),
	links:
		kind === "full"
			? [
					{ id: id(70), code: "k7qm4x", name: "店の公式サイトの予約ボタン", isActive: true, reservationCount: 128 },
					{ id: id(71), code: "p2ws9d", name: "レジ横の QR", isActive: true, reservationCount: 0 },
					{ id: id(72), code: "h5rt8n", name: "去年の忘年会のちらし", isActive: false, reservationCount: 41 },
				]
			: [],
});

const reviewStore = (part: Partial<ReviewStore> = {}): ReviewStore => ({
	id: id(80),
	name: NAME,
	organizationName: "株式会社 灯り商店ホールディングス",
	restaurantId: id(21),
	restaurantName: NAME,
	restaurantAddress: ADDRESS,
	restaurantPhones: [{ value: PHONE, source: "import" }],
	verificationStatus: "pending",
	...part,
});
const verificationsOf = (kind: SetupKind): VerificationReview[] =>
	kind === "bare"
		? []
		: [
				{ method: "document", hasDocument: true, isCodePassed: false, previousCount: 2, isTakenByOther: true },
				{ method: "phone_call", hasDocument: false, isCodePassed: true, previousCount: 0, isTakenByOther: false },
			].map((row, index) => ({
				id: id(90 + index),
				status: "pending",
				createdAt: ago(3 - index),
				reviewedAt: null,
				rejectCode: null,
				websiteUrl: null,
				store: reviewStore(),
				...row,
			}));
const requestsOf = (kind: SetupKind): ChangeRequestReview[] => {
	if (kind === "bare") return [];
	const base = { status: "pending" as const, rejectCode: null, reviewedAt: null, createdAt: ago(2) };
	return [
		{
			...base,
			id: id(95),
			kind: "new_restaurant",
			before: {},
			after: { name: "灯り 二子玉川", address: "東京都世田谷区玉川 0-0-0", phone: PHONE, website: URL_LONG },
			reason: "1 月に開きます",
			store: reviewStore({
				name: "灯り 二子玉川",
				restaurantId: null,
				restaurantName: null,
				restaurantAddress: null,
				restaurantPhones: [],
			}),
			similar: [{ id: id(22), name: "灯り", address: "東京都世田谷区玉川 1-0-0" }],
		},
		{
			...base,
			id: id(96),
			kind: "location",
			before: { address: ADDRESS },
			after: { address: "東京都世田谷区三軒茶屋 1-0-0" },
			reason: "移転しました",
			store: reviewStore(),
			similar: [],
		},
	];
};
const disputesOf = (kind: SetupKind): DisputeReview[] =>
	kind === "bare"
		? []
		: [
				{
					id: id(97),
					status: "open",
					restaurantName: NAME,
					current: reviewStore(),
					claimant: reviewStore({ id: id(81), name: "灯り", organizationName: "見本フーズ" }),
					currentDocumentId: id(98),
					claimantDocumentId: null,
					respondBy: new Date(NOW + 5 * 86_400_000).toISOString(),
					createdAt: ago(2),
				},
			];

export async function openSetup(page: Page, options: Options = {}): Promise<{ sent: Sent[]; root: string }> {
	const { kind = "full", permissions = BUSINESS_PERMISSIONS, isBroken = false } = options;
	const store = await openStore(page, { ledger: "one", permissions, theme: options.theme });
	const sent: Sent[] = [];
	const base = `/v1/business/stores/${STORE_ID}`;
	const me: Me = { ...store.me(), isOperator: options.isOperator ?? false };
	const status = options.isClosed ? "closed" : kind === "full" ? "active" : "unverified";
	me.stores = me.stores.map((item) => ({ ...item, name: NAME, status }));
	let pausedSlots: StorePage["pausedSlots"] = [];
	const read: Record<string, (query: URLSearchParams) => unknown> = {
		[`${base}/setup`]: () => setupOf(kind),
		[`${base}/setup/agreement`]: () => [],
		[`${base}/page`]: () => ({ ...pageOf(kind), pausedSlots }),
		[`${base}/hours`]: () => hoursOf(kind),
		[`${base}/special-days`]: (query) => calendarOf(kind, query.get("from")!, query.get("to")!),
		[`${base}/reception`]: () => receptionOf(kind),
		[`${base}/floor`]: () => floorOf(kind),
		[`${base}/verification`]: () => verificationOf(kind),
		[`${base}/booking-links`]: () => linksOf(kind),
		[`${base}/support-grant`]: () => ({ grant: null }),
		"/v1/admin/verifications": () => verificationsOf(kind),
		"/v1/admin/change-requests": () => requestsOf(kind),
		"/v1/admin/disputes": () => disputesOf(kind),
		"/v1/business/store-candidates": (query) =>
			query.get("name") === "無い店"
				? []
				: [
						{ id: id(21), name: NAME, address: ADDRESS, hasPhone: true, isVerifiedByOther: false },
						{ id: id(22), name: "灯り 梅田", address: null, hasPhone: false, isVerifiedByOther: true },
					],
	};
	await page.route("**/v1/**", async (route) => {
		const request = route.request();
		const { pathname, searchParams } = new URL(request.url());
		const method = request.method();
		const ok = (data: unknown) => route.fulfill({ json: { success: true, data } });
		const fail = (status: number, code: string) =>
			route.fulfill({ status, json: { success: false, data: null, code, errorCode: code, details: {} } });
		if (pathname === "/v1/business/me") return ok(me);
		const key = `${method} ${pathname.replace(base, "")}`;
		const isMine =
			pathname in read ||
			key.startsWith("PUT /") ||
			key in (options.answers ?? {}) ||
			pathname.startsWith("/v1/admin/");
		if (method === "POST" && pathname === `${base}/reception/preview`) return ok(previewOf());
		if (!isMine && !/\/(setup|special-days|verification|booking-links|page|change-requests)(\/|$)/.test(pathname)) {
			return route.fallback();
		}
		if (isBroken) return fail(500, "INTERNAL");
		if (method === "GET") return ok(options.answers?.[key] ?? read[pathname]?.(searchParams) ?? null);
		const isJson = request.headers()["content-type"]?.includes("json");
		const body = isJson ? request.postDataJSON() : null;
		sent.push({ method, path: pathname, body });
		const refused = options.refuse?.[key];
		if (key === "PUT /page/slots/visibility" && !refused) {
			const { slot, isPaused } = body as { slot: ServingSlot; isPaused: boolean };
			pausedSlots = SERVING_SLOTS.filter((one) => (one === slot ? isPaused : pausedSlots.includes(one)));
			return route.fulfill({ status: 204 });
		}
		// 保存した内容を返す（本物の API と同じ）
		const saved =
			method === "PUT" && pathname in read ? { ...(read[pathname]!(searchParams) as object), ...body } : null;
		return refused ? fail(409, refused) : ok(options.answers?.[key] ?? saved);
	});
	return { sent, root: store.root };
}
