import type { Page } from "@playwright/test";
import type {
	GuestPayPage,
	PaymentAccount,
	PaymentList,
	PaymentListItem,
	PolicyInput,
	PolicyList,
	ReservationPaymentDetail,
	ReservationPolicy,
} from "@shared/contracts/payments";
import { buildTerms, type PolicyKind } from "@shared/domain/cancellationFee";
import { baseKindOf, dueNowMinor, policyText, policyTextLines } from "@shared/domain/paymentPolicy";
import type { BusinessPermission } from "@shared/domain/permissions";
import { ORG_ID, openOrg, type OrgKind } from "./org";
import { STORE_ID } from "./store";
import { TODAY } from "./test";

/**
 * 決済の画面の相手。`openOrg` のあとに重ねる。客に見せる文と金額は shared の計算を通して作るので、
 * 規則の計算が変われば画面の試験もいっしょに変わる。
 */
const NOW = Date.parse(`${TODAY}T18:00:00+09:00`);
const HOUR = 3_600_000;
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
export const LONG_STORE = "炭火焼鳥と土鍋ごはん 灯り 三軒茶屋駅前本店";
export const PAY_TOKEN = `nbp_${"a".repeat(43)}`;
export const NEXT = "/m/nbr_practice-token";

const rule = (n: number, input: Partial<PolicyInput> & Pick<PolicyInput, "name">): ReservationPolicy => ({
	kind: "card_guarantee",
	conditions: { target: "any", courseIds: [], minParty: null, maxParty: null, daysOfWeek: [] },
	amountMinor: null,
	amountPer: "person",
	tiers: [
		{ unit: "day", before: 1, rateBp: 3000 },
		{ unit: "day", before: 0, rateBp: 5000 },
	],
	noShowRateBp: 10_000,
	averageSpendMinor: null,
	basisNote: "前日までに仕入れる食材費と、空席になった場合の平均的な売上をもとに算出しています",
	autoChargeAfterHours: null,
	id: id(700 + n),
	policyKey: id(720 + n),
	version: 1,
	publishedMs: NOW - 30 * 24 * HOUR,
	...input,
});
const COURSE = rule(1, {
	name: "コース予約",
	conditions: { target: "course", courseIds: [], minParty: null, maxParty: null, daysOfWeek: [] },
});
const SEAT = rule(2, {
	name: "席のみの予約",
	conditions: { target: "seat", courseIds: [], minParty: null, maxParty: null, daysOfWeek: [] },
	tiers: [],
	noShowRateBp: 5000,
	averageSpendMinor: 5000,
});
const LONG = rule(3, {
	name: "年末年始と特別営業の期間に受ける、貸切を含む大人数の宴会コースのご予約",
	kind: "deposit",
	conditions: { target: "course", courseIds: [id(731), id(732)], minParty: 8, maxParty: 40, daysOfWeek: [5, 6] },
	amountMinor: 2000,
	autoChargeAfterHours: 24,
});
const rules = (kind: OrgKind) => (kind === "many" ? [LONG, COURSE, SEAT] : kind === "one" ? [COURSE] : []);

export type AccountStatus = PaymentAccount["status"];
export const accountOf = (status: AccountStatus, isMock = true): PaymentAccount => ({
	status,
	canCharge: status === "active",
	canPayout: status === "active",
	missing:
		status === "pending"
			? ["business", "representative", "identity_document", "bank_account", "website", "terms"]
			: status === "restricted"
				? ["identity_document", "other"]
				: [],
	dueMs: status === "restricted" ? NOW + 6 * 24 * HOUR : null,
	payoutSchedule: status === "active" ? "weekly" : null,
	syncedMs: status === "none" ? null : NOW - 60_000,
	stores: [
		{ id: STORE_ID, name: LONG_STORE, isLinked: status !== "none" },
		{ id: id(2), name: "灯り 梅田", isLinked: status !== "none" },
		{ id: id(3), name: "Akari Omotesando International Wine & Charcoal Grill", isLinked: false },
	],
	isMock,
});

const item = (n: number, input: Partial<PaymentListItem>): PaymentListItem => ({
	reservationId: id(800 + n),
	code: `K7Q${n}XP`,
	guestName: "鳴海 遥斗",
	startMs: NOW - (n + 1) * 24 * HOUR,
	partySize: 2,
	reservationStatus: "no_show",
	paymentStatus: "fee_pending",
	isDisputed: false,
	heldMinor: 0,
	feeMinor: 12_000,
	currency: "JPY",
	updatedMs: NOW - n * HOUR,
	...input,
});
const itemsOf = (kind: OrgKind): PaymentListItem[] => {
	if (kind === "empty") return [];
	const first = item(1, {});
	if (kind === "one") return [first];
	return [
		first,
		item(2, { guestName: "Maximiliana von Habsburg-Lothringen", partySize: 24, feeMinor: 288_000 }),
		// 深夜 1 時 30 分の来店。前の日の営業の 25:30 と出す
		item(3, {
			startMs: Date.parse("2026-12-23T01:30:00+09:00"),
			guestName: null,
			paymentStatus: "fee_failed",
			feeMinor: 6000,
		}),
		item(4, {
			guestName: "早乙女 京香",
			paymentStatus: "captured",
			isDisputed: true,
			heldMinor: 48_000,
			feeMinor: null,
		}),
	];
};
const visitOf = (startMs: number, serviceDate: string) => ({
	startMs,
	serviceDate,
	timeZone: "Asia/Tokyo",
	dayEndHour: 29,
});
const textOf = (policy: ReservationPolicy, partySize: number, locale = "ja") => {
	const terms = buildTerms(policy, {
		partySize,
		courseTotalMinor: policy.conditions.target === "course" ? 6000 * partySize : null,
		currency: "JPY",
	})!;
	const visit = visitOf(Date.parse("2026-12-28T19:30:00+09:00"), "2026-12-28");
	return {
		terms,
		text: policyText(
			{ policy, storeName: LONG_STORE, currency: "JPY", locale, booking: { terms, visit } },
			baseKindOf(policy, policy.conditions.target),
		),
	};
};

/** 予約 1 件の決済。請求するかどうかを決める所 */
export const detailOf = (input: Partial<ReservationPaymentDetail> = {}): ReservationPaymentDetail => {
	const { terms, text } = textOf(COURSE, 2);
	return {
		reservationId: id(801),
		reservationStatus: "no_show",
		paymentStatus: "fee_pending",
		isDisputed: false,
		kind: "card_guarantee",
		agreed: {
			atMs: NOW - 9 * 24 * HOUR,
			lines: policyTextLines(text),
			maxFeeMinor: terms.maxFeeMinor,
			currency: "JPY",
		},
		fee: {
			feeMinor: 12_000,
			reason: "charged",
			rateBp: 10_000,
			baseMinor: 12_000,
			tier: null,
			isCapped: false,
			currency: "JPY",
		},
		main: {
			id: id(901),
			purpose: "card_guarantee",
			status: "card_saved",
			amountMinor: 0,
			capturedMinor: 0,
			refundedMinor: 0,
			currency: "JPY",
			cardBrand: "visa",
			cardLast4: "4242",
			failureCode: null,
			createdMs: NOW - 9 * 24 * HOUR,
		},
		feePayment: null,
		unreturned: [],
		refunds: [],
		disputes: [],
		actions: {
			charge: { suggestedMinor: 12_000, maxMinor: 12_000, minMinor: 50, untilMs: NOW + 20 * 24 * HOUR },
			waive: true,
			refund: null,
			link: null,
		},
		isMock: true,
		...input,
	};
};

type PageInput = Partial<Omit<GuestPayPage, "kind">> & { kind?: Exclude<PolicyKind, "none">; locale?: string };
export function payPageOf({ kind = "card_guarantee", locale = "ja", ...input }: PageInput = {}): GuestPayPage {
	const policy: ReservationPolicy = kind === "card_guarantee" ? COURSE : { ...COURSE, kind, amountMinor: null };
	const { terms, text } = textOf(policy, 2, locale);
	return {
		purpose: "booking",
		state: "open",
		kind,
		store: { name: LONG_STORE, phone: "+81300000000" },
		reservation: {
			status: "hold",
			startMs: Date.parse("2026-12-28T19:30:00+09:00"),
			serviceDate: "2026-12-28",
			timeZone: "Asia/Tokyo",
			dayEndHour: 29,
			partySize: 2,
			courses: [{ name: "冬の炭火焼鳥と土鍋ごはんのおまかせコース（全 9 品）", quantity: 2 }],
		},
		isRequest: false,
		dueNowMinor: dueNowMinor(terms),
		maxFeeMinor: terms.maxFeeMinor,
		currency: "JPY",
		policy: text,
		expiresMs: NOW + 15 * 60_000,
		card: null,
		problem: null,
		isMock: true,
		...input,
	};
}

type Options = {
	kind?: OrgKind;
	account?: AccountStatus;
	/** 本物の決済会社につないだ店。画面から «お試し» が消える */
	isLive?: boolean;
	detail?: ReservationPaymentDetail;
	permissions?: readonly BusinessPermission[];
	isBroken?: boolean;
	theme?: "light" | "dark";
};
export type Sent = { method: string; path: string; body: unknown };

/** 店と会社の側 */
export async function openPayments(page: Page, options: Options = {}): Promise<{ sent: Sent[] }> {
	const { kind = "many", isLive, isBroken } = options;
	await openOrg(page, { kind, permissions: options.permissions, theme: options.theme, hasStore: true });
	const sent: Sent[] = [];
	let account = accountOf(options.account ?? "active", !isLive);
	let items = rules(kind);
	let detail = options.detail ?? detailOf();
	const policies = (): PolicyList => ({
		items,
		courses: [
			{ id: id(731), name: "忘年会 貸切コース", priceMinor: 8000 },
			{ id: id(732), name: "新年会コース", priceMinor: 7000 },
		],
		storeName: LONG_STORE,
		currency: "JPY",
		account: { status: account.status, canCharge: account.canCharge },
		isMock: !isLive,
	});
	const list = (view: string | null): PaymentList => {
		const all = itemsOf(kind);
		const todo = all.filter((row) => row.paymentStatus === "fee_pending" || row.paymentStatus === "fee_failed");
		return { items: view === "all" ? all : todo, nextCursor: null, todoCount: todo.length, isMock: !isLive };
	};
	const accountPath = `/v1/business/organizations/${ORG_ID}/payment-account`;
	const base = `/v1/business/stores/${STORE_ID}`;
	await page.route(/\/v1\/business\/.*(payment|cancellation-fee|refunds)/, async (route) => {
		const request = route.request();
		const url = new URL(request.url());
		const path = decodeURIComponent(url.pathname);
		const method = request.method();
		const ok = (data: unknown) => route.fulfill({ json: { success: true, data } });
		if (isBroken) {
			return route.fulfill({
				status: 500,
				json: { success: false, data: null, code: "INTERNAL", errorCode: "INTERNAL" },
			});
		}
		const body = method === "GET" ? null : (request.postDataJSON() as Record<string, unknown> | null);
		if (method !== "GET") sent.push({ method, path, body });
		switch (`${method} ${path}`) {
			case `GET ${accountPath}`:
				return ok(account);
			case `POST ${accountPath}/onboarding-link`:
				account = accountOf(account.status === "none" ? "pending" : account.status, !isLive);
				return ok({ url: new URL("/app/org/payouts?from=done", page.url()).href, expiresMs: NOW + 5 * 60_000 });
			case `POST ${accountPath}/mock-state`:
				account = { ...accountOf(body!.status as AccountStatus), payoutSchedule: account.payoutSchedule };
				return ok(account);
			case `PATCH ${accountPath}`:
				account = { ...account, payoutSchedule: body!.payoutSchedule as PaymentAccount["payoutSchedule"] };
				return ok(account);
			case `PUT ${accountPath}/stores`: {
				const linked = body!.storeIds as string[];
				account = {
					...account,
					stores: account.stores.map((row) => ({ ...row, isLinked: linked.includes(row.id) })),
				};
				return ok(account);
			}
			case `GET ${base}/payment-policies`:
				return ok(policies());
			case `POST ${base}/payment-policies`:
				items = [...items, rule(10 + items.length, body as PolicyInput)];
				return ok(policies());
			case `GET ${base}/reservation-payments`:
				return ok(list(url.searchParams.get("view")));
		}
		if (path.endsWith("/payment")) return ok(detail);
		if (path.endsWith("/cancellation-fee")) {
			const isCharge = body!.action === "charge";
			detail = detailOf({
				paymentStatus: isCharge ? "fee_paid" : "waived",
				feePayment: isCharge
					? {
							...detail.main!,
							id: id(902),
							purpose: "cancellation_fee",
							status: "succeeded",
							amountMinor: body!.amountMinor as number,
							capturedMinor: body!.amountMinor as number,
						}
					: null,
				actions: { charge: null, waive: false, refund: isCharge ? { maxMinor: 12_000 } : null, link: null },
			});
			return ok(detail);
		}
		return ok(path.includes("/payment-policies") ? policies() : detail);
	});
	return { sent };
}

/** 客の側。answer を変えると、次に聞かれたときの返事が変わる */
export async function openPay(
	page: Page,
	first: GuestPayPage | "missing" | "error",
): Promise<{ sent: Sent[]; pay: Pay }> {
	const sent: Sent[] = [];
	const pay: Pay = { page: first, afterCard: null, afterSync: null, isCut: false };
	await page.route("**/v1/booking/**", async (route) => {
		const request = route.request();
		const path = new URL(request.url()).pathname;
		const ok = (data: unknown) => route.fulfill({ json: { success: true, data } });
		const fail = (status: number, code: string) =>
			route.fulfill({ status, json: { success: false, data: null, code, errorCode: code } });
		if (pay.isCut) return route.abort("internetdisconnected");
		if (!path.startsWith(`/v1/booking/pay/${PAY_TOKEN}`)) return fail(404, "NOT_FOUND");
		if (pay.page === "missing") return fail(404, "NOT_FOUND");
		if (pay.page === "error") return fail(500, "INTERNAL");
		if (request.method() !== "GET") sent.push({ method: request.method(), path, body: request.postDataJSON() });
		if (path.endsWith("/session")) {
			return ok({
				mode: "setup",
				clientSecret: "practice",
				publishableKey: null,
				accountId: "acct_mock_practice",
				isMock: true,
			});
		}
		if (path.endsWith("/test-card") && pay.afterCard) pay.page = pay.afterCard;
		if (path.endsWith("/sync") && pay.afterSync) pay.page = pay.afterSync;
		return ok(pay.page);
	});
	return { sent, pay };
}
type Pay = {
	page: GuestPayPage | "missing" | "error";
	afterCard: GuestPayPage | null;
	afterSync: GuestPayPage | null;
	isCut: boolean;
};
