import type { Page } from "@playwright/test";
import type { PublicCoupon } from "@shared/contracts/coupons";
import type {
	GuestBookingPage,
	GuestCalendar,
	GuestHold,
	GuestReservation,
	GuestSlots,
	GuestWait,
} from "@shared/contracts/guestBooking";
import { ALLERGENS, OCCASIONS } from "@shared/domain/guestBooking";
import { TODAY } from "./test";

/** 客の予約ページ（/r/:key）と確認ページ（/m/:token）の相手。日付と時刻は、試験の «いま» から決まる */
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const NOW = Date.parse(`${TODAY}T18:00:00+09:00`);
const dayAfter = (days: number) =>
	new Date(NOW + days * 24 * HOUR).toLocaleDateString("sv-SE", { timeZone: "Asia/Tokyo" });
export const DAY = dayAfter(3);
export const TOKEN = `nbm_${"a".repeat(43)}`;
export const WAIT_TOKEN = `nbw_${"a".repeat(43)}`;
export const POLICY_ID = id(901);
export const KEY = "akari";
const LONG_STORE = "炭火焼鳥と土鍋ごはん 灯り 三軒茶屋駅前本店 別館";
const at = (date: string, minute: number) => Date.parse(`${date}T00:00:00+09:00`) + minute * MINUTE;

const PAGE: GuestBookingPage = {
	storeId: id(1),
	key: KEY,
	restaurantId: id(2),
	storeName: LONG_STORE,
	storePhone: "+81312345678",
	timeZone: "Asia/Tokyo",
	isPractice: false,
	state: "open",
	pausedUntilMs: null,
	confirmMode: "instant",
	minParty: 1,
	maxParty: 8,
	firstDate: dayAfter(1),
	lastDate: dayAfter(60),
	isWaitlistOpen: true,
	courses: [
		{
			id: id(11),
			name: "旬の魚と季節野菜をたっぷり使った、料理長おまかせのお祝いコース（乾杯の飲み物つき）",
			description: "前日までのご予約で、デザートのプレートにお名前を入れます。",
			priceAmount: 6000,
			priceCurrency: "JPY",
			priceUnit: "person",
			durationMinutes: 120,
			minParty: 1,
			maxParty: 8,
			imageUrls: [],
		},
	],
	seatTypes: [
		{ id: id(21), name: "テーブル" },
		{ id: id(22), name: "カウンター" },
	],
	questions: [
		{
			id: id(31),
			label: "駐車場を利用しますか",
			kind: "yes_no",
			options: [],
			isRequired: true,
		},
	],
	notePrompt: null,
	cancelPolicyText: null,
	changeDeadlineMinutes: 180,
};
const slotsOf = (date: string, isFull: boolean): GuestSlots => {
	const minutes = [690, 720, 750, 1080, 1110, 1140, 1170, 1200];
	return {
		date,
		slots: minutes.map((minute, index) => ({
			startMs: at(date, minute),
			endMs: at(date, minute + 120),
			minute,
			isFew: index % 3 === 1,
			isAvailable: !isFull,
			reason: isFull ? "full" : null,
			shortStay: null,
		})),
		dayReason: isFull ? "full" : null,
		alternatives: isFull
			? {
					times: [],
					days: [1, 2].map((n) => ({ date: dayAfter(3 + n), startMs: at(dayAfter(3 + n), 1140), minute: 1140 })),
					seatTypes: [],
					stores: [{ key: "akari-2", name: "灯り 池尻大橋店", startMs: at(date, 1140), minute: 1140 }],
					canWait: true,
				}
			: null,
	};
};
const BOOKED: GuestReservation = {
	id: id(501),
	code: "K7M2Q9",
	status: "confirmed",
	storeId: PAGE.storeId,
	storeKey: KEY,
	restaurantId: PAGE.restaurantId,
	storeName: LONG_STORE,
	storePhone: PAGE.storePhone,
	storeAddress: "東京都見本区見本町1-2-3",
	timeZone: "Asia/Tokyo",
	isPractice: false,
	startMs: at(DAY, 1140),
	endMs: at(DAY, 1260),
	serviceDate: DAY,
	partySize: 2,
	childCount: 1,
	seatType: PAGE.seatTypes[0]!,
	courses: [
		{ courseId: id(11), name: PAGE.courses[0]!.name, quantity: 2, unitAmount: 6000, currency: "JPY", content: null },
	],
	guestName: "Maximiliana von Habsburg-Lothringen",
	hasEmail: true,
	request: "ベビーカーで伺います。入口に近い席だと助かります。",
	allergies: [ALLERGENS.shrimp, "キウイ"],
	occasion: OCCASIONS.birthday,
	lateMinutes: null,
	isGuestConfirmed: false,
	cancelledBy: null,
	holdExpiresMs: null,
	paymentStatus: "none",
	payment: null,
	settlement: null,
	cancelPolicyText: null,
	changeDeadlineMs: at(DAY, 960),
	canChange: true,
	canCancel: true,
};
const WAIT: GuestWait = {
	token: WAIT_TOKEN,
	status: "waiting",
	storeKey: KEY,
	storeName: LONG_STORE,
	storePhone: PAGE.storePhone,
	timeZone: "Asia/Tokyo",
	date: DAY,
	fromMs: at(DAY, 1080),
	toMs: at(DAY, 1200),
	partySize: 2,
	hasEmail: true,
	offer: null,
	reservationToken: null,
};

const coupon = (n: number, extra: Partial<PublicCoupon>): PublicCoupon => ({
	id: id(700 + n),
	title: "平日のお会計割引",
	benefitKind: "amount_off",
	benefitMinor: 1000,
	percentBp: null,
	currency: "JPY",
	minSpendMinor: 8000,
	perPartyLimit: 1,
	audience: "all",
	reuseDays: 30,
	validFrom: TODAY,
	validUntil: dayAfter(30),
	...extra,
});
export const FIRST_VISIT = "初めての方へ、旬の食材を使った本日の小鉢をサービスする特別なクーポン";
export const LATER = "来月のクーポン";
export const COUPONS: readonly PublicCoupon[] = [
	coupon(1, {}),
	coupon(2, { title: FIRST_VISIT, benefitKind: "item", benefitMinor: 400, perPartyLimit: 4, audience: "first_visit" }),
	coupon(3, { title: LATER, validFrom: dayAfter(31), validUntil: dayAfter(60) }),
];

/** 画面の状態の名前 → API の返事 */
export const BOOKING_PAGES = {
	open: {},
	full: {},
	request: { confirmMode: "request" },
	paused: { state: "paused", pausedUntilMs: NOW + 2 * HOUR },
	off: { state: "off" },
	practice: { isPractice: true },
	missing: {},
	error: {},
	offline: {},
} as const satisfies Record<string, Partial<GuestBookingPage>>;
export const RESERVATIONS = {
	confirmed: {},
	requested: { status: "requested" },
	unpaid: {
		status: "hold",
		holdExpiresMs: NOW + 25 * MINUTE,
		paymentStatus: "pending",
		payment: {
			kind: "card_guarantee",
			amountMinor: 0,
			currency: "JPY",
			payToken: `nbp_${"a".repeat(43)}`,
			expiresMs: NOW + 25 * MINUTE,
		},
	},
	soon: { startMs: NOW + 20 * HOUR, endMs: NOW + 22 * HOUR, changeDeadlineMs: NOW + 4 * HOUR },
	late: { changeDeadlineMs: NOW - HOUR, canChange: false, canCancel: false },
	refused: { status: "cancelled", cancelledBy: "store", canChange: false, canCancel: false },
	refunded: {
		status: "cancelled",
		cancelledBy: "guest",
		canChange: false,
		canCancel: false,
		paymentStatus: "partially_refunded",
		settlement: { fee: "paid", feeMinor: 3000, refundMinor: 7000, currency: "JPY" },
	},
} as const satisfies Record<string, Partial<GuestReservation>>;
export const WAITS = {
	waiting: {},
	notified: {
		status: "notified",
		offer: { startMs: at(DAY, 1110), minute: 1110, expiresMs: NOW + 25 * MINUTE },
	},
	closed: { status: "closed" },
} as const satisfies Record<string, Partial<GuestWait>>;

type Sent = { method: string; path: string; body: unknown };
type Options = {
	booking?: keyof typeof BOOKING_PAGES;
	reservation?: keyof typeof RESERVATIONS;
	/** 確認ページに表示する予約の内容。入力した内容と一致させる場合に指定する */
	booked?: Partial<GuestReservation>;
	wait?: keyof typeof WAITS;
	/** キャンセルのときに請求する額 */
	feeMinor?: number;
	hasPolicy?: boolean;
	/** クーポンを出している店舗。初回限定の 1 枚は、確定のときに断られる */
	hasCoupons?: boolean;
};
export async function openGuestPages(page: Page, options: Options = {}): Promise<{ sent: Sent[] }> {
	const { booking = "open", feeMinor = 0, hasPolicy = false, hasCoupons = false } = options;
	const sent: Sent[] = [];
	let reservation: GuestReservation = {
		...BOOKED,
		...RESERVATIONS[options.reservation ?? "confirmed"],
		...options.booked,
	};
	let attached: PublicCoupon | null = null;
	let wait: GuestWait = { ...WAIT, ...WAITS[options.wait ?? "waiting"] };
	const calendar: GuestCalendar = {
		days: Array.from({ length: 61 }, (_, n) => ({
			date: dayAfter(n),
			state: n === 0 ? "not_open" : n % 7 === 5 ? "closed" : booking === "full" && n === 3 ? "full" : "available",
		})),
	};
	const holdOf = (startMs: number, partySize: number): GuestHold => ({
		id: BOOKED.id,
		token: TOKEN,
		startMs,
		endMs: startMs + 2 * HOUR,
		partySize,
		expiresMs: NOW + 10 * MINUTE,
		confirmMode: PAGE.confirmMode,
		terms: hasPolicy
			? {
					policyId: POLICY_ID,
					kind: "card_guarantee",
					dueNowMinor: 0,
					maxFeeMinor: 6000,
					currency: "JPY",
					lines: ["前日までのキャンセルは無料です。", "当日のキャンセルは、コース料金の 50% をいただきます。"],
				}
			: null,
	});
	// 切れていることを、ブラウザの回線の状態でも伝える（通信だけを止めると、サーバー側の失敗に見える）
	if (booking === "offline") {
		await page.addInitScript(() => Object.defineProperty(navigator, "onLine", { get: () => false }));
	}
	await page.route(/\/v1\/(restaurants\/[^/]+\/(booking|coupons)|booking)(\/|\?|$)/, async (route) => {
		const request = route.request();
		const { pathname: path, searchParams } = new URL(request.url());
		const method = request.method();
		const body = method === "GET" ? null : request.postDataJSON();
		const ok = (data: unknown) => route.fulfill({ json: { success: true, data } });
		const fail = (status: number, code: string, details?: object) =>
			route.fulfill({ status, json: { success: false, data: null, code, errorCode: code, details } });
		if (booking === "offline") return route.abort("internetdisconnected");
		if (booking === "missing") return fail(404, "NOT_FOUND");
		if (booking === "error") return fail(500, "INTERNAL");
		if (method !== "GET") sent.push({ method, path, body });
		if (path.endsWith("/booking/page")) return ok({ ...PAGE, ...BOOKING_PAGES[booking] });
		if (path.endsWith("/booking/calendar")) return ok(calendar);
		if (path.endsWith("/slots")) {
			const date = searchParams.get("date") ?? DAY;
			return ok(slotsOf(date, booking === "full" && date === DAY));
		}
		if (path.endsWith("/holds")) return ok(holdOf(body.startMs, body.partySize));
		if (path.endsWith("/hold")) return ok(holdOf(body.startMs ?? BOOKED.startMs, body.partySize ?? 2));
		if (path.endsWith("/coupons")) return ok({ items: hasCoupons ? COUPONS : [] });
		if (path.endsWith("/coupon")) {
			return ok({ coupon: attached && { ...attached, state: "reserved", reason: null, useId: id(801) } });
		}
		if (path.endsWith("/confirm")) {
			attached = COUPONS.find((item) => item.id === body.couponId) ?? null;
			if (attached?.audience === "first_visit") {
				return fail(409, "COUPON_NOT_USABLE", { reason: "first_visit_only" });
			}
			return ok({ id: BOOKED.id, code: BOOKED.code, status: "confirmed", token: TOKEN, payment: null });
		}
		if (path.endsWith("/cancel-preview")) {
			const fee = { feeMinor, currency: "JPY", reason: feeMinor > 0 ? "charged" : "no_policy" };
			return ok({ fee, refund: { refundMinor: 0 }, next: null });
		}
		if (path.endsWith("/cancel")) {
			reservation = {
				...reservation,
				status: "cancelled",
				cancelledBy: "guest",
				settlement: feeMinor > 0 ? { fee: "due", feeMinor, refundMinor: 0, currency: "JPY" } : null,
				canChange: false,
				canCancel: false,
			};
			return ok(reservation);
		}
		if (path.endsWith("/reconfirm")) {
			reservation = { ...reservation, isGuestConfirmed: true };
			return ok(reservation);
		}
		if (path.endsWith("/leave")) wait = { ...wait, status: "closed" };
		if (path.includes("/waitlist")) return ok(wait);
		if (method === "PATCH") reservation = { ...reservation, ...body };
		return ok(reservation);
	});
	return { sent };
}
