import type { InvoiceDetail } from "@shared/contracts/billing";
import { Printer } from "lucide-react";
import { useLocale, useT } from "../../lib/i18n";
import { formatMonth } from "../../lib/time";
import { Badge, Button, DemoBadge, ErrorState, Notice, SkeletonRows } from "../../ui";
import { useMoney } from "../payments/money";
import { usePaymentsQuery } from "../payments/api";
import { Breakdown } from "./Breakdown";
import { billingMessages } from "./messages";
import { billingPath, INVOICE_TONES, longDate } from "./words";

/** 請求書 1 枚。適格請求書に要る記載をすべて出し、そのまま印刷できる */
export function InvoiceView({ organizationId, invoiceId }: { organizationId: string; invoiceId: string }) {
	const t = useT(billingMessages);
	const locale = useLocale();
	const invoice = usePaymentsQuery<InvoiceDetail>(billingPath(organizationId, `/invoices/${invoiceId}`));
	const { data } = invoice;
	const money = useMoney(data?.currency ?? "JPY");
	if (!data) {
		return invoice.isError ? (
			<ErrorState error={invoice.error} onRetry={() => void invoice.refetch()} />
		) : (
			<SkeletonRows />
		);
	}
	const { issuer } = data;
	const period = ({ from, to }: { from: string; to: string }) =>
		t("period", { from: longDate(from, locale), to: longDate(to, locale) });
	const facts = [
		{ label: t("invoiceNumber"), value: data.number },
		{ label: t("issuedOn"), value: longDate(data.issuedMs, locale) },
		{ label: t("paidOn"), value: data.paidMs !== null && data.totalMinor > 0 ? longDate(data.paidMs, locale) : null },
		{ label: t("recurringPeriod"), value: period(data.recurring) },
		{ label: t("usagePeriod"), value: period(data.usage) },
	].filter((fact) => fact.value !== null);
	return (
		<article data-paper className="flex max-w-[720px] flex-col gap-6">
			<header className="flex flex-wrap items-start justify-between gap-4">
				<div className="flex min-w-[min(100%,16rem)] flex-1 flex-col gap-2">
					<div className="flex flex-wrap items-center gap-2.5">
						<h2 className="text-title font-bold">
							{t("invoiceTitle")} {t("month", { month: formatMonth(data.periodStart, locale) })}
						</h2>
						<Badge tone={INVOICE_TONES[data.status]}>{t(`invoice_${data.status}`)}</Badge>
						{data.isMock && <DemoBadge />}
					</div>
					<p className="text-section font-semibold break-words">{t("to", { name: data.billingName })}</p>
				</div>
				<div className="no-print flex flex-wrap gap-2">
					{data.pdfUrl && (
						<a
							href={data.pdfUrl}
							target="_blank"
							rel="noreferrer"
							className="inline-flex min-h-tap items-center px-2 font-medium text-link hover-fine:underline hover-fine:underline-offset-4">
							{t("openPdf")}
						</a>
					)}
					<Button icon={<Printer aria-hidden className="size-5" />} onClick={() => window.print()}>
						{t("print")}
					</Button>
				</div>
			</header>
			{data.isMock && <Notice>{t("mockInvoice")}</Notice>}
			<p className="text-title font-bold tabular-nums">
				{money(data.totalMinor)} <span className="text-note font-semibold text-ink-3">{t("total")}</span>
			</p>
			<dl className="grid grid-cols-[minmax(9rem,auto)_1fr] gap-x-4 gap-y-1.5 text-body">
				{facts.map((fact) => (
					<div key={fact.label} className="contents">
						<dt className="text-ink-3">{fact.label}</dt>
						<dd className="break-words">{fact.value}</dd>
					</div>
				))}
			</dl>
			<Breakdown {...data} />
			<section className="flex flex-col gap-1 border-t border-line pt-4">
				<h3 className="text-note font-semibold text-ink-3">{t("issuer")}</h3>
				<p className="font-semibold">{issuer.name}</p>
				{issuer.address && <p className="whitespace-pre-line text-ink-2">{issuer.address}</p>}
				{issuer.registrationNumber ? (
					<p className="tabular-nums">
						{t("registrationNumber")} {issuer.registrationNumber}
					</p>
				) : (
					<p className="max-w-[60ch] text-note text-ink-2">{t("noRegistrationNumber")}</p>
				)}
			</section>
		</article>
	);
}
