import type { AdsMoneyMode, CampaignSummary } from "@shared/contracts/ads";
import type { CampaignStatus } from "@shared/domain/ads/campaign";
import { formatMoney } from "@shared/domain/paymentPolicy";
import { useLocale, useT } from "../../lib/i18n";
import { formatDate } from "../../lib/time";
import { Badge, Notice, type BadgeTone } from "../../ui";
import { adsMessages } from "./messages";

const TONES: Partial<Record<CampaignStatus, BadgeTone>> = {
	rejected: "warn",
	awaiting_payment: "warn",
	paused: "warn",
	active: "ok",
};
export function StatusBadge({ status }: { status: CampaignStatus }) {
	const t = useT(adsMessages);
	return <Badge tone={TONES[status] ?? "neutral"}>{t(status)}</Badge>;
}

/** 金額と期間の書き方。一覧・作成・詳細で同じにする */
export function useAdsText() {
	const t = useT(adsMessages);
	const locale = useLocale();
	const date = (value: string) => formatDate(value, locale);
	return {
		date,
		money: (minor: number, currency: string) => formatMoney(minor, currency, locale),
		period: ({ startsOn, endsOn }: Pick<CampaignSummary, "startsOn" | "endsOn">) =>
			t("period", { from: date(startsOn), to: date(endsOn) }),
	};
}

export function MoneyNotice({ mode }: { mode: AdsMoneyMode }) {
	const t = useT(adsMessages);
	return mode === "off" ? (
		<Notice tone="warn" title={t("moneyOffTitle")}>
			<p>{t("moneyOffBody")}</p>
		</Notice>
	) : (
		<Notice title={t("moneyFakeTitle")}>
			<p>{t("moneyFakeBody")}</p>
		</Notice>
	);
}
