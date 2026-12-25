import type { PayoutBatch, PayoutBatches } from "@shared/contracts/ads";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { apiFetch } from "../../../lib/api";
import { useLocale, useT } from "../../../lib/i18n";
import { Badge, Button, ConfirmDialog, EmptyState, ErrorState, SkeletonRows, Table, type Column } from "../../../ui";
import { FormError } from "../../store-setup/SettingsPage";
import { MoneyNotice, useAdsText } from "../parts";
import { adsOpsMessages } from "./messages";
import { opsAdsKey, useOpsAdsSend } from "./useOpsAds";

/** 月ごとの振込。精算を確定した担当者とは別の管理者が承認し、振込予定日に振り込む */
export function Payouts() {
	const t = useT(adsOpsMessages);
	const locale = useLocale();
	const { money, date } = useAdsText();
	const { send, isBusy, error: sendError } = useOpsAdsSend({ OTHER_OPERATOR_REQUIRED: t("payoutOther") });
	const [asking, setAsking] = useState<PayoutBatch | null>(null);
	const { data, error, refetch } = useQuery({
		queryKey: opsAdsKey("payouts"),
		networkMode: "always",
		queryFn: ({ signal }) => apiFetch<PayoutBatches>("/v1/admin/ads/payouts", { signal }),
	});
	if (!data) return error ? <ErrorState error={error} onRetry={() => void refetch()} /> : <SkeletonRows />;
	const month = ({ periodStart }: PayoutBatch) =>
		new Intl.DateTimeFormat(locale, { timeZone: "UTC", year: "numeric", month: "long" }).format(new Date(periodStart));
	/** 月・金額・日付は、列の幅が狭くても途中で折り返さない */
	const whole = (text: string) => <span className="whitespace-nowrap">{text}</span>;
	const columns: Column<PayoutBatch>[] = [
		{ key: "month", header: t("month"), isTitle: true, cell: (batch) => whole(month(batch)) },
		{
			key: "creators",
			header: t("creators"),
			align: "right",
			width: "4.5rem",
			cell: ({ creators }) => whole(t("people", { n: creators })),
		},
		{
			key: "gross",
			header: t("payoutGross"),
			align: "right",
			cell: ({ grossMinor, currency }) => whole(money(grossMinor, currency)),
		},
		{
			key: "fee",
			header: t("payoutFee"),
			align: "right",
			cell: ({ feeMinor, currency }) => whole(money(feeMinor, currency)),
		},
		{
			key: "net",
			header: t("payoutNet"),
			align: "right",
			cell: ({ netMinor, currency }) => whole(money(netMinor, currency)),
		},
		{ key: "payoutOn", header: t("payoutOn"), cell: ({ payoutOn }) => whole(date(payoutOn)) },
		{
			key: "state",
			header: t("payoutState"),
			cell: (batch) => (
				<div className="flex flex-wrap items-center gap-2">
					<Badge tone={batch.status === "draft" ? "warn" : "neutral"}>{t(`payout_${batch.status}`)}</Badge>
					{batch.failed > 0 && <span className="text-note text-ink-2">{t("failed", { n: batch.failed })}</span>}
				</div>
			),
		},
		{
			key: "action",
			header: "",
			cell: (batch) =>
				batch.status === "draft" &&
				data.money !== "off" && <Button onClick={() => setAsking(batch)}>{t("payoutApprove")}</Button>,
		},
	];
	return (
		<>
			<MoneyNotice mode={data.money} />
			<FormError text={sendError} />
			<Table
				caption={t("payoutsOf")}
				columns={columns}
				rows={data.items}
				rowKey={(batch) => batch.id}
				empty={<EmptyState title={t("payoutsNone")} body={t("payoutsNoneBody")} />}
			/>
			{asking && (
				<ConfirmDialog
					isOpen
					isBusy={isBusy}
					isDanger={false}
					title={t("payoutTitle", { month: month(asking) })}
					body={
						<div className="flex flex-col gap-2">
							<p>
								{t("payoutBody", {
									date: date(asking.payoutOn),
									people: t("people", { n: asking.creators }),
									amount: money(asking.netMinor, asking.currency),
									gross: money(asking.grossMinor, asking.currency),
									fee: money(asking.feeMinor, asking.currency),
								})}
							</p>
							{data.money === "fake" && <p className="font-semibold">{t("payoutDemo")}</p>}
						</div>
					}
					confirmLabel={t("payoutApprove")}
					onClose={() => setAsking(null)}
					onConfirm={() =>
						void send(`/payouts/${asking.id}/approve`, {}, t("payoutDone")).finally(() => setAsking(null))
					}
				/>
			)}
		</>
	);
}
