import type { PaymentListItem, PaymentRow, ReservationPaymentDetail } from "@shared/contracts/payments";
import type { BadgeTone } from "../../ui";
import type { paymentMessages } from "./messages";

type Key = keyof (typeof paymentMessages)["ja"];
type Status = PaymentListItem["paymentStatus"];

/** 人が決める・直すことが残っているものだけ色を付ける。ほかは灰のまま（全部に色が付くと、どれも目立たない） */
export const TONES: Partial<Record<Status, BadgeTone>> = {
	pending: "warn",
	fee_pending: "warn",
	fee_failed: "danger",
	captured: "ok",
	fee_paid: "ok",
};

/** いまの状態の 1 文と、そこに入れる額 */
export function nowOf(detail: ReservationPaymentDetail): { key: Key; amountMinor: number } {
	const { paymentStatus, main, feePayment } = detail;
	const held = (row: PaymentRow | null) => (row ? row.capturedMinor - row.refundedMinor : 0);
	switch (paymentStatus) {
		case "none":
			return { key: "badge_none", amountMinor: 0 };
		case "fee_pending": {
			const amountMinor = feePayment?.amountMinor ?? 0;
			if (feePayment?.status === "requires_action") return { key: "now_fee_waiting", amountMinor };
			if (feePayment?.status === "processing") return { key: "now_fee_checking", amountMinor };
			// 通らなかったあとの待ち。まだ一度も答えが無いなら «確かめています»
			if (feePayment?.status === "pending") {
				return { key: feePayment.failureCode ? "now_fee_retry" : "now_fee_checking", amountMinor };
			}
			return { key: "now_fee_pending", amountMinor };
		}
		case "fee_paid":
			return { key: "now_fee_paid", amountMinor: feePayment?.capturedMinor ?? 0 };
		default:
			return { key: `now_${paymentStatus}`, amountMinor: held(main) };
	}
}

/** カード会社の code を、店の人が次の手を選べるだけの粗さにする */
export function whyOf(code: string | null): Key | null {
	if (!code || code === "waived" || code === "superseded") return null;
	if (code === "insufficient_funds") return "why_insufficient_funds";
	if (code === "expired_card") return "why_expired_card";
	return code.includes("authentication") ? "why_authentication" : "why_other";
}

const BRANDS: Readonly<Record<string, string>> = {
	visa: "Visa",
	mastercard: "Mastercard",
	jcb: "JCB",
	amex: "American Express",
	diners: "Diners Club",
	discover: "Discover",
	unionpay: "UnionPay",
};
export const cardText = (brand: string | null, last4: string | null): string | null =>
	last4 ? `${BRANDS[brand ?? ""] ?? ""} •••• ${last4}`.trim() : null;
