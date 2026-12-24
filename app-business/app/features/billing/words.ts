import type { BillingCheck, BillingContractStatus, BillingRule, InvoiceStatus } from "@shared/contracts/billing";
import type { EligibilityCheckKey } from "@shared/domain/eligibility";
import type { BadgeTone } from "../../ui";
import type { billingMessages } from "./messages";

type Key = keyof (typeof billingMessages)["ja"];

export const billingPath = (organizationId: string, rest = "") =>
	`/v1/business/organizations/${encodeURIComponent(organizationId)}/billing${rest}`;

/** 足りない条件を直す画面 */
const FIX: Readonly<Record<EligibilityCheckKey, string>> = {
	verified: "verify",
	hours_days: "page/hours",
	menu_items: "menus",
	photos: "photos",
	fresh_days: "page",
	pos_days: "settings/pos",
};
export const fixPathOf = (storeId: string, check: EligibilityCheckKey) => `/app/${storeId}/${FIX[check]}`;

const percent = (bp: number) => Math.floor(bp / 100);
/** 条件の «いま»。率は切り捨てる（79.9% を 80% と見せると、満たしたように見える） */
export function nowOf({ check, current, need }: BillingCheck): { key: Key; params: Record<string, number> } | null {
	if (check === "verified") return null;
	if (check === "pos_days") {
		return current === null
			? { key: "now_pos_none", params: {} }
			: { key: "now_pos_days", params: { n: percent(current), need: percent(need) } };
	}
	if (current === null) return { key: "now_fresh_never", params: {} };
	return { key: `now_${check}`, params: { n: current } };
}

export const RULE_TONES: Readonly<Record<BillingRule["state"], BadgeTone>> = {
	met: "ok",
	grace: "warn",
	unmet: "neutral",
};
export const CONTRACT_TONES: Readonly<Record<BillingContractStatus, BadgeTone>> = {
	trialing: "neutral",
	active: "ok",
	past_due: "danger",
	cancelled: "neutral",
};
export const INVOICE_TONES: Readonly<Record<InvoiceStatus, BadgeTone>> = {
	paid: "ok",
	unpaid: "danger",
	processing: "neutral",
	free: "neutral",
	void: "neutral",
};
/** 請求の暦は、店舗の場所にかかわらず日本時間 */
export const BILLING_ZONE = { timeZone: "Asia/Tokyo", dayEndHour: 24 };
/** 契約と請求書の日付は年まで書く */
export const longDate = (value: string | number, locale: string): string =>
	typeof value === "number"
		? new Intl.DateTimeFormat(locale, { dateStyle: "long", timeZone: BILLING_ZONE.timeZone }).format(value)
		: new Intl.DateTimeFormat(locale, { dateStyle: "long", timeZone: "UTC" }).format(Date.parse(`${value}T00:00:00Z`));

/** 1/1000 最小単位の単価。12500 → 12.5。割り切れる単価に «.0» を付けない */
export const unitMinor = (unitMilli: number): number => unitMilli / 1000;
