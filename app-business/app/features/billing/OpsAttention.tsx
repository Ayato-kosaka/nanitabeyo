import type { BillingAdmin, BillingAlert, HeldVisit } from "@shared/contracts/billing";
import { formatMoney } from "@shared/domain/paymentPolicy";
import { useId, useState } from "react";
import { useT } from "../../lib/i18n";
import { formatMonth } from "../../lib/time";
import {
	Button,
	ConfirmDialog,
	ErrorState,
	Facts,
	List,
	ListRow,
	Notice,
	Section,
	showToast,
	SkeletonRows,
} from "../../ui";
import { usePaymentsQuery, usePaymentsSend } from "../payments/api";
import { useMoment } from "../payments/money";
import { billingOpsMessages, holdNames } from "./opsMessages";
import { BILLING_ZONE, longDate } from "./words";

const DAY_MS = 86_400_000;

/** 人が決めないと進まないもの: 保留した還元と、止まっている請求 */
export function OpsAttention() {
	const t = useT(billingOpsMessages);
	const admin = usePaymentsQuery<BillingAdmin>("/v1/admin/billing");
	if (!admin.data) {
		return admin.isError ? <ErrorState error={admin.error} onRetry={() => void admin.refetch()} /> : <SkeletonRows />;
	}
	const { alerts, held } = admin.data;
	return (
		<>
			<Section title={t("alerts")} description={t("alertsHint")}>
				{alerts.length === 0 ? (
					<p className="text-ink-3">{t("noAlerts")}</p>
				) : (
					<List label={t("alerts")}>
						{alerts.map((alert) => (
							<Alert key={alert.invoiceId} alert={alert} />
						))}
					</List>
				)}
			</Section>
			<Section title={t("held")} description={t("heldHint")}>
				{held.length === 0 ? (
					<p className="text-ink-3">{t("noHeld")}</p>
				) : (
					held.map((visit) => <Held key={visit.useId} visit={visit} />)
				)}
			</Section>
		</>
	);
}

function Alert({ alert }: { alert: BillingAlert }) {
	const t = useT(billingOpsMessages);
	const nameOf = useT(holdNames);
	const days = alert.issuedMs === null ? 0 : Math.floor((Date.now() - alert.issuedMs) / DAY_MS);
	return (
		<ListRow
			title={`${alert.organizationName} ${t("period", { month: formatMonth(alert.periodStart) })}`}
			description={alert.hold ? nameOf(alert.hold) : t("unpaid", { n: days })}
			trailing={
				<span className="font-semibold tabular-nums">{formatMoney(alert.totalMinor, alert.currency, "ja")}</span>
			}
		/>
	);
}

function Held({ visit }: { visit: HeldVisit }) {
	const t = useT(billingOpsMessages);
	const headingId = useId();
	const moment = useMoment(BILLING_ZONE);
	const { send, isBusy } = usePaymentsSend();
	const [isAsking, setIsAsking] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const decide = async (isApproved: boolean) => {
		setIsAsking(false);
		setError(null);
		const result = await send("POST", `/v1/admin/billing/visits/${visit.useId}/decision`, { isApproved });
		if (result.ok) showToast({ message: t(isApproved ? "approved" : "declined") });
		else setError(result.error);
	};
	return (
		<article
			aria-labelledby={headingId}
			className="flex flex-col gap-3 rounded-l border border-line-strong bg-surface p-4">
			<div>
				<h3 id={headingId} className="text-section font-bold [overflow-wrap:anywhere]">
					{visit.storeName}
				</h3>
				<p className="text-note text-ink-3">{visit.organizationName}</p>
			</div>
			<Notice tone="warn">{t(`reason_${visit.reason}`)}</Notice>
			<Facts
				items={[
					{ label: t("reservationCode"), value: visit.reservationCode },
					{ label: t("visitDate"), value: longDate(visit.serviceDate, "ja") },
					{ label: t("party"), value: t("partyValue", { n: visit.partySize }) },
					{
						label: t("bill"),
						value: visit.billMinor === null ? t("billNone") : formatMoney(visit.billMinor, visit.currency, "ja"),
					},
					{ label: t("settled"), value: visit.settledMs === null ? t("billNone") : moment.at(visit.settledMs) },
					...(visit.accountAgeDays === null
						? []
						: [{ label: t("account"), value: t("accountValue", { n: visit.accountAgeDays }) }]),
				]}
			/>
			{error && (
				<div role="alert">
					<Notice tone="danger">{error}</Notice>
				</div>
			)}
			<div className="flex flex-wrap gap-2">
				<Button isBusy={isBusy} onClick={() => void decide(true)}>
					{t("approve")}
				</Button>
				<Button isBusy={isBusy} onClick={() => setIsAsking(true)}>
					{t("decline")}
				</Button>
			</div>
			<ConfirmDialog
				isOpen={isAsking}
				onClose={() => setIsAsking(false)}
				onConfirm={() => void decide(false)}
				title={t("declineTitle")}
				body={t("declineBody")}
				confirmLabel={t("decline")}
			/>
		</article>
	);
}
