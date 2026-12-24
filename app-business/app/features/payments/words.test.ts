import type { PaymentRow, ReservationPaymentDetail } from "@shared/contracts/payments";
import { PAYMENT_STATUSES } from "@shared/domain/ledger/types";
import { describe, expect, it } from "vitest";
import { paymentMessages } from "./messages";
import { cardText, nowOf, whyOf } from "./words";

const row = (extra: Partial<PaymentRow>): PaymentRow => ({
	id: "id",
	purpose: "cancellation_fee",
	status: "pending",
	amountMinor: 5_000,
	capturedMinor: 0,
	refundedMinor: 0,
	currency: "JPY",
	cardBrand: "visa",
	cardLast4: "4242",
	failureCode: null,
	createdMs: 0,
	...extra,
});
const detail = (extra: Partial<ReservationPaymentDetail>) =>
	({ paymentStatus: "fee_pending", main: null, feePayment: null, ...extra }) as ReservationPaymentDetail;

describe("お金の状態の言葉", () => {
	it("どの状態にもバッジと説明文がある", () => {
		for (const paymentStatus of PAYMENT_STATUSES) {
			expect(paymentMessages.ja).toHaveProperty(`badge_${paymentStatus}`);
			expect(paymentMessages.ja).toHaveProperty(nowOf(detail({ paymentStatus })).key);
		}
	});
	it("«未決定»«客の支払い待ち»«確かめ中»«もう一度試す» を言い分ける", () => {
		const keyOf = (feePayment: PaymentRow | null) => nowOf(detail({ feePayment })).key;
		expect(keyOf(null)).toBe("now_fee_pending");
		expect(keyOf(row({ status: "requires_action" }))).toBe("now_fee_waiting");
		expect(keyOf(row({}))).toBe("now_fee_checking");
		expect(keyOf(row({ failureCode: "insufficient_funds" }))).toBe("now_fee_retry");
	});
	it("返したあとの残りを出す", () => {
		const main = row({ capturedMinor: 10_000, refundedMinor: 7_000 });
		expect(nowOf(detail({ paymentStatus: "partially_refunded", main })).amountMinor).toBe(3_000);
	});
	it("知らない理由は «断られた» とだけ言う。知らないブランドでも下 4 桁は出す", () => {
		expect(whyOf("do_not_honor")).toBe("why_other");
		expect(whyOf("waived")).toBeNull();
		expect(cardText("jcb", "0505")).toBe("JCB •••• 0505");
		expect(cardText("newbrand", "1234")).toBe("•••• 1234");
		expect(cardText("visa", null)).toBeNull();
	});
});
