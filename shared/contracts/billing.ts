/**
 * #2197 利用料（契約・次回の請求・割引の条件・請求書）の API の入出力。
 *
 * 【設計】
 * - 金額はすべて最小単位の整数（円なら 1 = 1 円）。料金・割引の額・条件の数は、契約した料金の版から返す。
 *   画面にも、この型にも、具体的な数を書かない。
 * - 毎月の料金はその月の分を月初に、使った分と来店の還元は前の月の分を、同じ 1 枚で請求する。
 */
import { z } from "zod";
import type { EligibilityCheckKey } from "../domain/eligibility";
import type { VisitExclusion, VisitReview } from "../domain/visitCredit";
import { dateSchema, idSchema, optionalTextSchema, type Page, pageInput, textSchema } from "./common";
import { testCardInput } from "./payments";

export type BillingLineKind = "recurring" | "usage" | "discount" | "adjustment";
export type BillingLine = {
	kind: BillingLineKind;
	item: string;
	/** 割引の行なら、その規則 */
	rule: string | null;
	name: string;
	quantity: number;
	/** 1/1000 最小単位。使った分の行だけ */
	unitMilli: number | null;
	amountMinor: number;
	taxRateBp: number;
};
export type BillingTax = { rateBp: number; taxableMinor: number; taxMinor: number };
export type BillingStoreLines = { storeId: string; name: string; subtotalMinor: number; lines: readonly BillingLine[] };

export type BillingCheck = {
	check: EligibilityCheckKey;
	isMet: boolean;
	/** いまの数。数える対象が無ければ null */
	current: number | null;
	need: number;
};
export type BillingRule = {
	rule: string;
	name: string;
	/** 1 か月に引く額 */
	amountMinor: number;
	/** met: 条件を満たしている / grace: 満たしていないが、猶予の間は割引が続く / unmet: 割引なし */
	state: "met" | "grace" | "unmet";
	/** state = grace のとき、割引が終わるまでの日数 */
	graceDaysLeft: number;
	/** 判定した日。まだ 1 度も判定していなければ null */
	judgedOn: string | null;
	checks: readonly BillingCheck[];
};
/** クーポンの来店による還元。次の請求に入る分 */
export type BillingVisits = {
	/** 1 組あたりの額 */
	perVisitMinor: number;
	/** 還元の対象の組数（確定前を含む）と、確定待ちの組数 */
	countedVisits: number;
	pendingVisits: number;
	/** 運営が確認している組数 */
	reviewVisits: number;
	/** 還元の額と、この月に差し引ける上限 */
	earnedMinor: number;
	capMinor: number;
	/** 上限に届くまでの組数。もう届いていれば 0 */
	visitsToCap: number;
	/** これを満たしていないため、差し引けない割引の条件の名前。満たしていれば null */
	blockedBy: string | null;
};
export type BillingContractStatus = "trialing" | "active" | "past_due" | "cancelled";
export type BillingContract = {
	planName: string;
	status: BillingContractStatus;
	/** 契約中の毎月の行の名前 */
	items: readonly string[];
	startedOn: string;
	/** 無料期間の後の、最初の日 */
	trialEndsOn: string | null;
	cancelOn: string | null;
	rules: readonly BillingRule[];
	visits: BillingVisits | null;
};
export type BillingStore = {
	storeId: string;
	name: string;
	/** null なら契約がまだ無い */
	contract: BillingContract | null;
};

/** 次に請求する 1 枚の見込み。確定は毎月 5 日 */
export type BillingEstimate = {
	/** この月の分の請求 */
	periodStart: string;
	/** 請求が確定する日 */
	issueOn: string;
	stores: readonly BillingStoreLines[];
	taxes: readonly BillingTax[];
	subtotalMinor: number;
	taxMinor: number;
	totalMinor: number;
};

/** free: 0 円のため請求なし / processing: 決済会社に確認中 */
export type InvoiceStatus = "paid" | "unpaid" | "processing" | "free" | "void";
export type InvoiceSummary = {
	id: string;
	periodStart: string;
	status: InvoiceStatus;
	currency: string;
	totalMinor: number;
	/** 請求が確定した時刻 */
	issuedMs: number;
	paidMs: number | null;
};
/** 適格請求書（インボイス）として要る記載を、すべて持つ */
export type InvoiceDetail = InvoiceSummary & {
	/** 決済会社が付けた請求書番号 */
	number: string | null;
	issuer: { name: string; address: string | null; registrationNumber: string | null };
	billingName: string;
	/** 毎月の料金の対象期間・使った分の対象期間（end はその日を含む） */
	recurring: { from: string; to: string };
	usage: { from: string; to: string };
	stores: readonly BillingStoreLines[];
	taxes: readonly BillingTax[];
	subtotalMinor: number;
	taxMinor: number;
	/** 決済会社が作った PDF */
	pdfUrl: string | null;
	isMock: boolean;
};

export const BILLING_PROBLEMS = [
	"declined",
	"insufficient_funds",
	"expired_card",
	"authentication_required",
	"no_card",
	"try_again",
] as const;
export type BillingProblem = (typeof BILLING_PROBLEMS)[number];
/** 支払いの済んでいない、いちばん古い請求 */
export type BillingDue = {
	invoiceId: string;
	periodStart: string;
	totalMinor: number;
	currency: string;
	problem: BillingProblem | null;
	/** 支払いの期限 */
	payBy: string;
	isOverdue: boolean;
};

/** `GET /v1/business/organizations/:organizationId/billing` */
export type BillingOverview = {
	currency: string;
	today: string;
	isMock: boolean;
	stores: readonly BillingStore[];
	/** 契約が無い・次の請求が無いときは null */
	next: BillingEstimate | null;
	/** 見込みを計算できない（運営が確認中） */
	isOnHold: boolean;
	due: BillingDue | null;
	payment: { method: "card" | "bank_transfer"; brand: string | null; last4: string | null };
	contact: { name: string | null; defaultName: string; email: string | null; ccEmails: readonly string[] };
};
/** `GET …/billing/invoices` */
export const invoiceListInput = pageInput;
export type InvoiceList = Page<InvoiceSummary>;
/** `GET …/billing/visits/:storeId`。還元の対象の月（既定は、次の請求に入る月）の来店 */
export type BillingVisitRow = {
	useId: string;
	serviceDate: string;
	partySize: number;
	couponTitle: string;
	state: "credited" | "pending" | "review" | "excluded";
	reason: VisitExclusion | null;
};
export type BillingVisitList = { month: string; items: readonly BillingVisitRow[] };
export const billingVisitsInput = z.object({ month: dateSchema.optional() });

const email = z.string().trim().toLowerCase().email().max(254);
/** `PUT …/billing/contact`。請求書の宛名と、送付先 */
export const billingContactInput = z.object({
	name: optionalTextSchema(100),
	email: email.nullable(),
	/** 請求書の写しの送付先（経理・税理士など） */
	ccEmails: z.array(email).max(5),
});
export type BillingContactInput = z.output<typeof billingContactInput>;

/** `POST …/billing/card-setup`。カードの入力欄を開くための値。保存も記録もしない */
export type BillingCardSession = {
	setupId: string;
	clientSecret: string;
	publishableKey: string | null;
	isMock: boolean;
};
/** `POST …/billing/card-setup/finish` */
export const cardSetupInput = z.object({ setupId: z.string().regex(/^seti_[A-Za-z0-9_]{1,200}$/) });
/** `POST …/billing/card-setup/test-card`。お試しのときだけ。本物では 404 */
export const cardSetupTestInput = cardSetupInput.merge(testCardInput);
export type CardSetupResult = {
	isSaved: boolean;
	problem: BillingProblem | null;
	card: { brand: string; last4: string } | null;
};

// ==== 運営 ====

/** 自動で保留した還元。運営が確かめる */
export type HeldVisit = {
	useId: string;
	storeId: string;
	storeName: string;
	organizationName: string;
	/** 店舗に会計の記録を確認するときの番号 */
	reservationCode: string;
	serviceDate: string;
	partySize: number;
	billMinor: number | null;
	currency: string;
	reason: VisitReview;
	/** 会計が済んだ時刻と、会員になってからの日数 */
	settledMs: number | null;
	accountAgeDays: number | null;
};
export const HOLD_REASONS = [
	"unpriced_usage",
	"unused_adjustment",
	"plan_invalid",
	"currency_mismatch",
	"tax_rate_missing",
	"total_mismatch",
	"provider_refused",
	"bank_transfer",
	"unknown",
] as const;
export type HoldReason = (typeof HOLD_REASONS)[number];
/** 発行できていない・支払いの済んでいない請求 */
export type BillingAlert = {
	organizationId: string;
	organizationName: string;
	invoiceId: string;
	periodStart: string;
	currency: string;
	totalMinor: number;
	/** null なら発行済みで、支払い待ち */
	hold: HoldReason | null;
	issuedMs: number | null;
};
export type BillingPlan = {
	id: string;
	code: string;
	version: number;
	name: string;
	/** 選んだ店舗だけの行 */
	optionalItems: readonly { item: string; name: string }[];
};
export type StoreContractRow = {
	storeId: string;
	storeName: string;
	organizationId: string;
	organizationName: string;
	contract: {
		planVersionId: string;
		planName: string;
		status: BillingContractStatus;
		enabledItems: readonly string[];
		startedOn: string;
		trialEndsOn: string | null;
		cancelOn: string | null;
		lockNo: number;
	} | null;
};
/** `GET /v1/admin/billing` */
export type BillingAdmin = { held: readonly HeldVisit[]; alerts: readonly BillingAlert[] };
/** `POST /v1/admin/billing/visits/:useId/decision` */
export const visitDecisionInput = z.object({ isApproved: z.boolean() });
/** `GET /v1/admin/billing/contracts` */
export const contractListInput = pageInput.extend({ q: z.string().trim().max(100).optional() });
export type ContractList = Page<StoreContractRow> & { plans: readonly BillingPlan[] };
/** `PUT /v1/admin/billing/stores/:storeId/contract`。無ければ作り、あれば変える */
export const contractInput = z.object({
	planVersionId: idSchema,
	enabledItems: z.array(z.string().min(1).max(60)).max(20),
	startedOn: dateSchema,
	trialEndsOn: dateSchema.nullable(),
	/** この日から契約なし。月の途中でも、その月の分は請求する */
	cancelOn: dateSchema.nullable(),
	/** 開いたときの値。新しく作るときは null */
	lockNo: z.number().int().min(0).nullable(),
});
export type ContractInput = z.output<typeof contractInput>;
/** `POST /v1/admin/billing/stores/:storeId/adjustments`。請求後の減額・追加は、次の請求の行で行う */
export const adjustmentInput = z.object({
	id: idSchema,
	/** 正の数が «差し引く額» */
	amountMinor: z
		.number()
		.int()
		.min(-10_000_000)
		.max(10_000_000)
		.refine((value) => value !== 0),
	reason: textSchema(200),
});
export type AdjustmentInput = z.output<typeof adjustmentInput>;
