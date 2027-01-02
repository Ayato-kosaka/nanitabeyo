/**
 * #2197 決済の API の入出力（決済の規則・客のカードの画面・キャンセル料・返金・受取口座）。
 *
 * 【設計】
 * - 金額はすべて最小単位の整数（円なら 1 = 1 円）。率は 1 万分の 1（3000 = 30%）。
 * - カード番号はどの API も通らない。画面から決済会社へ直接送る。返すのはブランドと下 4 桁だけ。
 * - `clientSecret` は «その場で 1 回使う» 値。保存も記録もしない。
 */
import { z } from "zod";
import { POLICY_KINDS, type FeeQuote, type PolicyKind } from "../domain/cancellationFee";
import type { ReservationPaymentStatus } from "../domain/ledger/types";
import { POLICY_TARGETS, type PolicyText } from "../domain/paymentPolicy";
import type { ReservationStatus } from "../domain/reservationStatus";
import { idSchema, optionalTextSchema, pageInput, textSchema, type Page } from "./common";

/** 打ち間違い（0 が 1 つ多い）を止める上限 */
const money = z.number().int().min(0).max(10_000_000);
const rateBp = z.number().int().min(0).max(10_000);

// ==== カードの決まり（店） ====

export const policyTierSchema = z.object({
	unit: z.enum(["day", "hour"]),
	before: z.number().int().min(0).max(8760),
	rateBp,
	/** unit = day のとき、その日の «0 時からの分»。無ければ、日の変わり目から */
	minute: z.number().int().min(0).max(2160).nullish(),
});
export const policyConditionsSchema = z.object({
	target: z.enum(POLICY_TARGETS),
	courseIds: z.array(idSchema).max(100),
	minParty: z.number().int().min(1).max(1000).nullable(),
	maxParty: z.number().int().min(1).max(1000).nullable(),
	daysOfWeek: z.array(z.number().int().min(0).max(6)).max(7),
});
/** `POST /v1/business/stores/:storeId/payment-policies`。公開すると、これからの予約に効く */
export const policyInput = z.object({
	name: textSchema(60),
	kind: z.enum(POLICY_KINDS),
	conditions: policyConditionsSchema,
	amountMinor: money.nullable(),
	amountPer: z.enum(["person", "party"]),
	tiers: z.array(policyTierSchema).max(10),
	noShowRateBp: rateBp,
	averageSpendMinor: money.nullable(),
	basisNote: optionalTextSchema(500),
	/** 来なかったとき、何時間たったら自動で請求するか。null なら人が押すまで請求しない */
	autoChargeAfterHours: z.number().int().min(1).max(336).nullable(),
});
export type PolicyInput = z.output<typeof policyInput>;
/** `POST …/payment-policies/:policyKey/versions`。直したものを新しい版として公開する */
export const policyVersionInput = policyInput.extend({
	/** 開いたときの版。ほかの人が先に直していたら EDITED_BY_OTHERS */
	baseVersion: z.number().int().min(1),
});
export type PolicyVersionInput = z.output<typeof policyVersionInput>;
/** `PUT …/payment-policies/order`。上から順に見て、最初に当たった決まりを使う */
export const policyOrderInput = z.object({ policyKeys: z.array(idSchema).min(1).max(100) });

export type ReservationPolicy = PolicyInput & {
	id: string;
	/** 版が変わっても同じ */
	policyKey: string;
	version: number;
	publishedMs: number;
};
export type PolicyList = {
	/** 上から見る順 */
	items: readonly ReservationPolicy[];
	courses: readonly { id: string; name: string; priceMinor: number | null }[];
	storeName: string;
	currency: string;
	/** いまカードを受け付けられるか。だめなら、決まりは «文を見せるだけ» になる */
	account: { status: PaymentAccountStatus; canCharge: boolean };
	/** 本物のお金が動かない（お試し） */
	isMock: boolean;
};

// ==== 受取口座（会社） ====

export const PAYMENT_ACCOUNT_STATUSES = [
	"none",
	"pending",
	"in_review",
	"active",
	"restricted",
	"disconnected",
] as const;
export type PaymentAccountStatus = (typeof PAYMENT_ACCOUNT_STATUSES)[number];
export const PAYOUT_SCHEDULES = ["manual", "weekly", "monthly"] as const;
export type PayoutSchedule = (typeof PAYOUT_SCHEDULES)[number];
/** 決済会社が求めている情報を、店の人に分かるまとまりにしたもの */
export const REQUIREMENT_GROUPS = [
	"business",
	"representative",
	"identity_document",
	"bank_account",
	"website",
	"terms",
	"other",
] as const;
export type RequirementGroup = (typeof REQUIREMENT_GROUPS)[number];

/** `GET /v1/business/organizations/:organizationId/payment-account` */
export type PaymentAccount = {
	status: PaymentAccountStatus;
	canCharge: boolean;
	canPayout: boolean;
	missing: readonly RequirementGroup[];
	/** この時刻までに足りない情報を入れないと止まる */
	dueMs: number | null;
	/** null はまだ選んでいない */
	payoutSchedule: PayoutSchedule | null;
	syncedMs: number | null;
	stores: readonly { id: string; name: string; isLinked: boolean }[];
	isMock: boolean;
};
/** `POST …/payment-account/onboarding-link`。決済会社の画面を開く。1 回だけ・短い時間だけ使える */
export type OnboardingLink = { url: string; expiresMs: number };
/** `PATCH …/payment-account` */
export const payoutScheduleInput = z.object({ payoutSchedule: z.enum(PAYOUT_SCHEDULES) });
/** `PUT …/payment-account/stores`。この口座で受け取る店 */
export const accountStoresInput = z.object({ storeIds: z.array(idSchema).max(1000) });
/** `POST …/payment-account/mock-state`。お試しのときだけ、審査の進みを画面から動かす */
export const mockAccountInput = z.object({
	status: z.enum(["pending", "in_review", "active", "restricted", "disconnected"]),
});

// ==== 予約のお金（店） ====

export type PaymentRow = {
	id: string;
	purpose: "card_guarantee" | "reservation_deposit" | "reservation_prepay" | "cancellation_fee";
	status: string;
	amountMinor: number;
	capturedMinor: number;
	refundedMinor: number;
	currency: string;
	cardBrand: string | null;
	cardLast4: string | null;
	failureCode: string | null;
	createdMs: number;
};
/** いま店の人ができること。押せないときは null か false */
export type PaymentActions = {
	/** キャンセル料を請求する。maxMinor を越える額は受けない */
	charge: { suggestedMinor: number; maxMinor: number; minMinor: number; untilMs: number } | null;
	waive: boolean;
	refund: { maxMinor: number } | null;
	/** 客に送る支払い（またはカードの登録し直し）の画面 */
	link: { url: string; expiresMs: number } | null;
};
/** `GET /v1/business/stores/:storeId/reservations/:reservationId/payment` */
export type ReservationPaymentDetail = {
	reservationId: string;
	reservationStatus: ReservationStatus;
	paymentStatus: ReservationPaymentStatus;
	isDisputed: boolean;
	kind: PolicyKind | null;
	/** 客が同意した文の控え */
	agreed: { atMs: number; lines: readonly string[]; maxFeeMinor: number; currency: string } | null;
	/** 決まりどおりならいくらか。取り消し・来なかった予約だけ */
	fee: FeeQuote | null;
	/** 席の押さえに使ったカード・前払い */
	main: PaymentRow | null;
	/** キャンセル料の請求 */
	feePayment: PaymentRow | null;
	/** 新しい支払いに替わったのに、受け取った額が残っている前の支払い。店が返金する */
	unreturned: readonly PaymentRow[];
	refunds: readonly {
		id: string;
		paymentId: string;
		amountMinor: number;
		status: "pending" | "succeeded" | "failed";
		reason: string;
		/** 断られたまま、お客様に戻っていない */
		isUnreturned: boolean;
		createdMs: number;
	}[];
	disputes: readonly {
		id: string;
		amountMinor: number;
		status: string;
		reason: string | null;
		evidenceDueMs: number | null;
	}[];
	actions: PaymentActions;
	isMock: boolean;
};

export const FEE_ACTIONS = ["charge", "waive"] as const;
/** `POST …/reservations/:reservationId/cancellation-fee`。決まりより安くするときは amountMinor を下げる */
export const feeActionInput = z
	.object({
		action: z.enum(FEE_ACTIONS),
		amountMinor: z.number().int().min(1).max(10_000_000).optional(),
		reason: optionalTextSchema(200),
	})
	.refine((input) => input.action !== "charge" || input.amountMinor !== undefined, {
		message: "amount_required",
		path: ["amountMinor"],
	});
export type FeeActionInput = z.output<typeof feeActionInput>;

export const REFUND_REASONS = [
	"guest_cancelled",
	"store_cancelled",
	"duplicate",
	"adjustment",
	"party_reduced",
] as const;
export type RefundReason = (typeof REFUND_REASONS)[number];
/** `POST …/payments/:paymentId/refunds`。id は画面が決める。送り直しても 1 回しか返らない */
export const refundInput = z.object({
	id: idSchema,
	amountMinor: z.number().int().min(1).max(10_000_000),
	reason: z.enum(REFUND_REASONS),
});
export type RefundInput = z.output<typeof refundInput>;

export const PAYMENT_LIST_VIEWS = ["todo", "all"] as const;
/** `GET …/reservation-payments`。todo は «人が決めることが残っている» ものだけ */
export const paymentListInput = pageInput.extend({ view: z.enum(PAYMENT_LIST_VIEWS).default("todo") });
export type PaymentListItem = {
	reservationId: string;
	code: string;
	guestName: string | null;
	startMs: number;
	partySize: number;
	reservationStatus: ReservationStatus;
	paymentStatus: ReservationPaymentStatus;
	isDisputed: boolean;
	/** 受け取っている額（返した分は引いてある）。カードを預かっているだけなら 0 */
	heldMinor: number;
	/** 請求できる・請求した額 */
	feeMinor: number | null;
	currency: string;
	updatedMs: number;
};
export type PaymentList = Page<PaymentListItem> & { todoCount: number; isMock: boolean };

// ==== 客のカードの画面（/pay/:token） ====

/** booking: 予約の手続きの途中 / card: 戻した予約へカードを登録し直す / fee: キャンセル料の支払い */
export type PayPurpose = "booking" | "card" | "fee";
/**
 * open: 入力できる / processing: 決済会社の返事待ち / done: 済んだ /
 * expired: 時間切れ（席は手放した） / closed: もう要らない（取り消した・店が免除した）
 */
export type PayState = "open" | "processing" | "done" | "expired" | "closed";
/** `GET /v1/booking/pay/:token` と `POST …/sync` */
export type GuestPayPage = {
	purpose: PayPurpose;
	state: PayState;
	kind: Exclude<PolicyKind, "none">;
	store: { name: string; phone: string | null };
	reservation: {
		status: ReservationStatus;
		startMs: number;
		serviceDate: string;
		timeZone: string;
		/** 24 時を越える時刻を «25:30» と出すため */
		dayEndHour: number;
		partySize: number;
		courses: readonly { name: string; quantity: number }[];
	};
	/** 店が返事をしてから決まる。前払いも、返事までは枠を押さえるだけで請求しない */
	isRequest: boolean;
	/** いま払う額。カードの登録だけなら 0 */
	dueNowMinor: number;
	maxFeeMinor: number;
	currency: string;
	policy: PolicyText;
	expiresMs: number;
	card: { brand: string | null; last4: string | null } | null;
	/** 前の入力が通らなかった理由。文は画面が選ぶ */
	problem: PayProblem | null;
	isMock: boolean;
};
export const PAY_PROBLEMS = ["declined", "insufficient_funds", "authentication", "expired_card", "try_again"] as const;
export type PayProblem = (typeof PAY_PROBLEMS)[number];

/** `POST /v1/booking/pay/:token/session`。同意を記録し、カードの入力欄を開くための値を返す */
export const paySessionInput = z.object({
	/** 初めからチェックを付けない。客が自分で付けたときだけ true になる */
	isAgreed: z.literal(true),
	locale: z.string().trim().min(2).max(20).default("ja"),
});
export type PaySession = {
	/** setup: カードの登録 / payment: 支払い */
	mode: "setup" | "payment";
	clientSecret: string;
	publishableKey: string | null;
	accountId: string;
	isMock: boolean;
};
export const TEST_CARDS = [
	"success",
	"success_jcb",
	"authentication_on_setup",
	"authentication_always",
	"charge_declined",
	"insufficient_funds",
	"declined",
] as const;
export type TestCard = (typeof TEST_CARDS)[number];
/** `POST /v1/booking/pay/:token/test-card`。お試しのときだけ。本物では 404 */
export const testCardInput = z.object({
	card: z.enum(TEST_CARDS),
	/** 本人確認の画面で «認証しない» を押した */
	isAuthenticationRefused: z.boolean().default(false),
});
