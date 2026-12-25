import type { Page } from "@playwright/test";
import type {
	BillingAdmin,
	BillingContract,
	BillingOverview,
	BillingPlan,
	BillingRule,
	BillingStoreLines,
	BillingVisitList,
	CardSetupResult,
	ContractList,
	InvoiceDetail,
	InvoiceStatus,
	InvoiceSummary,
} from "@shared/contracts/billing";
import type { BusinessPermission } from "@shared/domain/permissions";
import { ORG_ID, openOrg, type Sent } from "./org";
import { LONG_STORE } from "./payments";
import { openStore, STORE_ID } from "./store";
import { TODAY } from "./test";

/** #2197 契約と請求の画面の相手。金額・率はすべて試験用の架空の値 */
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const NOW = Date.parse(`${TODAY}T18:00:00+09:00`);
const DAY = 86_400_000;
export const BILLING_PATH = "/app/org/billing";
export const INVOICE_ID = id(8101);
export const VISIT_ID = id(8201);

const listed = (state: BillingRule["state"]): BillingRule => ({
	rule: "listed",
	name: "店舗情報の掲載割引",
	amountMinor: 200,
	state,
	graceDaysLeft: state === "grace" ? 12 : 0,
	judgedOn: TODAY,
	checks: [
		{ check: "verified", isMet: true, current: 1, need: 1 },
		{ check: "hours_days", isMet: true, current: 30, need: 14 },
		{ check: "menu_items", isMet: true, current: 24, need: 10 },
		{ check: "photos", isMet: state === "met", current: state === "met" ? 8 : 3, need: 5 },
		{ check: "fresh_days", isMet: state === "met", current: state === "met" ? 4 : null, need: 45 },
	],
});
const linked: BillingRule = {
	rule: "linked",
	name: "POS レジ連携の割引",
	amountMinor: 100,
	state: "unmet",
	graceDaysLeft: 0,
	judgedOn: TODAY,
	checks: [{ check: "pos_days", isMet: false, current: 7990, need: 8000 }],
};
export const contract = (extra: Partial<BillingContract> = {}): BillingContract => ({
	planName: "試験用プラン",
	status: "active",
	items: ["予約台帳", "電話の応対"],
	startedOn: "2026-10-01",
	trialEndsOn: null,
	cancelOn: null,
	rules: [listed("met"), linked],
	visits: {
		perVisitMinor: 50,
		countedVisits: 9,
		pendingVisits: 4,
		reviewVisits: 1,
		earnedMinor: 450,
		capMinor: 500,
		visitsToCap: 1,
		blockedBy: null,
	},
	...extra,
});
const linesOf = (storeId: string, name: string): BillingStoreLines => ({
	storeId,
	name,
	subtotalMinor: 725,
	lines: [
		{ item: "base", rule: null, name: "予約台帳", kind: "recurring", quantity: 1, unitMilli: null, amountMinor: 1000 },
		{
			item: "voice_call",
			rule: null,
			name: "電話の応対",
			kind: "usage",
			quantity: 25,
			unitMilli: 15_000,
			amountMinor: 375,
		},
		{
			item: "base",
			rule: "listed",
			name: "店舗情報の掲載割引",
			kind: "discount",
			quantity: 1,
			unitMilli: null,
			amountMinor: -200,
		},
		{
			item: "base",
			rule: "visits",
			name: "クーポンの来店による還元",
			kind: "discount",
			quantity: 9,
			unitMilli: null,
			amountMinor: -450,
		},
	].map((line) => ({ ...line, taxRateBp: 1000 })) as unknown as BillingStoreLines["lines"],
});
const totalsOf = (stores: readonly BillingStoreLines[]) => {
	const subtotalMinor = stores.reduce((sum, store) => sum + store.subtotalMinor, 0);
	const taxMinor = Math.floor(subtotalMinor / 10);
	return {
		stores,
		subtotalMinor,
		taxMinor,
		totalMinor: subtotalMinor + taxMinor,
		taxes: [{ rateBp: 1000, taxableMinor: subtotalMinor, taxMinor }],
	};
};
export const overviewOf = (extra: Partial<BillingOverview> = {}): BillingOverview => {
	const stores = extra.stores ?? [{ storeId: STORE_ID, name: LONG_STORE, contract: contract() }];
	const billed = stores.filter((store) => store.contract).map((store) => linesOf(store.storeId, store.name));
	return {
		currency: "JPY",
		today: TODAY,
		isMock: true,
		next: billed.length > 0 ? { periodStart: "2027-01-01", issueOn: "2027-01-05", ...totalsOf(billed) } : null,
		isOnHold: false,
		due: null,
		payment: { method: "card", brand: "visa", last4: "4242" },
		contact: { name: null, defaultName: "灯り商店", email: null, ccEmails: [] },
		...extra,
		stores,
	};
};
export const manyStores = (): BillingOverview["stores"] => [
	{ storeId: STORE_ID, name: LONG_STORE, contract: contract() },
	{
		storeId: id(8301),
		name: "灯り 梅田",
		contract: contract({ status: "past_due", rules: [listed("grace"), linked], cancelOn: "2027-02-01" }),
	},
	{
		storeId: id(8302),
		name: "灯り 神戸",
		contract: contract({
			status: "trialing",
			trialEndsOn: "2027-02-01",
			visits: { ...contract().visits!, blockedBy: "店舗情報の掲載割引", visitsToCap: 0 },
		}),
	},
	{ storeId: id(8303), name: "灯り 仙台", contract: null },
];
export const dueOf = (extra: Partial<NonNullable<BillingOverview["due"]>> = {}): BillingOverview["due"] => ({
	invoiceId: INVOICE_ID,
	periodStart: "2026-12-01",
	totalMinor: 797,
	currency: "JPY",
	problem: "insufficient_funds",
	payBy: "2026-12-31",
	isOverdue: false,
	...extra,
});
const summary = (n: number, status: InvoiceStatus, periodStart: string): InvoiceSummary => ({
	id: id(8100 + n),
	periodStart,
	status,
	currency: "JPY",
	totalMinor: status === "free" ? 0 : 797,
	issuedMs: Date.parse(`${periodStart}T03:10:00+09:00`) + 4 * DAY,
	paidMs: status === "paid" ? Date.parse(`${periodStart}T03:10:00+09:00`) + 4 * DAY : null,
});
export const invoices: readonly InvoiceSummary[] = [
	summary(1, "paid", "2026-12-01"),
	summary(2, "unpaid", "2026-11-01"),
	summary(3, "processing", "2026-10-01"),
	summary(4, "free", "2026-09-01"),
];
export const invoiceOf = (extra: Partial<InvoiceDetail> = {}): InvoiceDetail => ({
	...invoices[0]!,
	...totalsOf([linesOf(STORE_ID, LONG_STORE)]),
	number: "PRACTICE-0001",
	issuer: { name: "発行者（試験用）", address: "東京都架空区 1-2-3", registrationNumber: "T0000000000000" },
	billingName: "株式会社灯り商店フードサービスホールディングス 経理部",
	recurring: { from: "2026-12-01", to: "2026-12-31" },
	usage: { from: "2026-11-01", to: "2026-11-30" },
	pdfUrl: null,
	isMock: true,
	...extra,
});
const visits: BillingVisitList = {
	month: "2026-12-01",
	items: (
		[
			["pending", null],
			["review", null],
			["excluded", "repeat"],
			["excluded", "not_member"],
			["credited", null],
		] as const
	).map(([state, reason], index) => ({
		useId: id(8210 + index),
		serviceDate: `2026-12-${20 - index}`,
		partySize: 2 + index,
		couponTitle: index === 0 ? "ご予約のお客様に、季節の小鉢とお好きなお飲み物を 1 杯ご用意します" : "最初の一品",
		state,
		reason,
	})),
};

type Options = {
	overview?: BillingOverview;
	invoice?: InvoiceDetail;
	/** カードの入力のあとの返事と、そのあとの画面 */
	afterCard?: { result: CardSetupResult; overview?: BillingOverview };
	/** «再度支払う» のあと */
	afterPay?: BillingOverview;
	isInvoicesEmpty?: boolean;
	isBroken?: boolean;
	permissions?: readonly BusinessPermission[];
	theme?: "light" | "dark";
};
export async function openBilling(page: Page, options: Options = {}) {
	await openOrg(page, { kind: "many", hasStore: true, permissions: options.permissions, theme: options.theme });
	const state = { overview: options.overview ?? overviewOf(), afterCard: options.afterCard };
	const sent: Sent[] = [];
	await page.route(/\/v1\/business\/organizations\/[^/]+\/billing/, async (route) => {
		const request = route.request();
		const path = new URL(request.url()).pathname.split(`/${ORG_ID}/billing`)[1]!;
		const method = request.method();
		const ok = (data: unknown) => route.fulfill({ json: { success: true, data } });
		if (options.isBroken) {
			return route.fulfill({
				status: 500,
				json: { success: false, data: null, code: "INTERNAL", errorCode: "INTERNAL" },
			});
		}
		if (method !== "GET") sent.push({ method, path, body: request.postDataJSON() });
		if (path === "/invoices") {
			return ok({ items: options.isInvoicesEmpty ? [] : invoices, nextCursor: null });
		}
		if (path.startsWith("/visits/")) return ok(visits);
		if (path.endsWith("/pay")) state.overview = options.afterPay ?? state.overview;
		else if (path.startsWith("/invoices/")) return ok(options.invoice ?? invoiceOf());
		if (path === "/card-setup") {
			return ok({ setupId: "seti_mock_1", clientSecret: "seti_mock_1_secret", publishableKey: null, isMock: true });
		}
		if (path.startsWith("/card-setup/")) {
			state.overview = state.afterCard?.overview ?? state.overview;
			return ok(state.afterCard?.result ?? { isSaved: true, problem: null, card: { brand: "visa", last4: "0003" } });
		}
		if (path === "/contact") {
			const { name } = request.postDataJSON() as { name: string };
			state.overview = { ...state.overview, contact: { ...state.overview.contact, name: name || null } };
		}
		return ok(state.overview);
	});
	return { sent, state };
}

// ---- 運営 ----

const PLANS: readonly BillingPlan[] = [
	{
		id: id(8401),
		code: "practice",
		version: 2,
		name: "試験用プラン",
		optionalItems: [{ item: "voice", name: "電話の応対" }],
	},
	{ id: id(8402), code: "practice", version: 1, name: "試験用プラン", optionalItems: [] },
];
const admin: BillingAdmin = {
	held: [
		{
			useId: VISIT_ID,
			storeId: STORE_ID,
			storeName: LONG_STORE,
			organizationName: "灯り商店",
			reservationCode: "PRACTICE",
			serviceDate: "2026-12-20",
			partySize: 4,
			billMinor: 1200,
			currency: "JPY",
			reason: "rapid",
			settledMs: NOW - 2 * DAY,
			accountAgeDays: 1,
		},
	],
	alerts: [
		{
			organizationId: ORG_ID,
			organizationName: "灯り商店",
			invoiceId: INVOICE_ID,
			periodStart: "2026-12-01",
			currency: "JPY",
			totalMinor: 797,
			hold: null,
			issuedMs: NOW - 17 * DAY,
		},
		{
			organizationId: id(8501),
			organizationName: "株式会社灯り商店フードサービスホールディングス",
			invoiceId: id(8502),
			periodStart: "2026-12-01",
			currency: "JPY",
			totalMinor: 1200,
			hold: "unpriced_usage",
			issuedMs: null,
		},
	],
};
export async function openOpsBilling(page: Page, options: { isEmpty?: boolean; isBroken?: boolean } = {}) {
	const store = await openStore(page, { ledger: "one" });
	const sent: Sent[] = [];
	let { held, alerts } = options.isEmpty ? { held: [], alerts: [] } : admin;
	const list: ContractList = {
		plans: options.isEmpty ? [] : PLANS,
		nextCursor: null,
		items: options.isEmpty
			? []
			: [
					{
						storeId: STORE_ID,
						storeName: LONG_STORE,
						organizationId: ORG_ID,
						organizationName: "灯り商店",
						contract: {
							planVersionId: id(8401),
							planName: "試験用プラン",
							status: "active",
							enabledItems: ["voice"],
							startedOn: "2026-10-01",
							trialEndsOn: null,
							cancelOn: null,
							lockNo: 3,
						},
					},
					{
						storeId: id(8303),
						storeName: "灯り 仙台",
						organizationId: ORG_ID,
						organizationName: "灯り商店",
						contract: null,
					},
				],
	};
	await page.route("**/v1/business/me", (route) =>
		route.fulfill({ json: { success: true, data: { ...store.me(), isOperator: true } } }),
	);
	await page.route(/\/v1\/admin\/billing/, (route) => {
		const request = route.request();
		const { pathname } = new URL(request.url());
		if (options.isBroken) return route.fulfill({ status: 500, json: { success: false, code: "INTERNAL" } });
		if (request.method() !== "GET") {
			sent.push({ method: request.method(), path: pathname, body: request.postDataJSON() });
			if (pathname.includes("/visits/")) held = [];
			return route.fulfill({ json: { success: true, data: null } });
		}
		const data = pathname.endsWith("/contracts") ? list : { held, alerts };
		return route.fulfill({ json: { success: true, data } });
	});
	return { sent };
}
