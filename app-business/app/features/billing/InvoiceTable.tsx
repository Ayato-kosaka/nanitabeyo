import type { InvoiceList, InvoiceSummary } from "@shared/contracts/billing";
import { useInfiniteQuery } from "@tanstack/react-query";
import { apiFetch } from "../../lib/api";
import { useLocale, useT } from "../../lib/i18n";
import { formatMonth } from "../../lib/time";
import { Badge, Button, ErrorState, List, ListRow, SkeletonRows } from "../../ui";
import { KEY } from "../payments/api";
import { formatMoney } from "@shared/domain/paymentPolicy";
import { useMoment } from "../payments/money";
import { billingMessages } from "./messages";
import { BILLING_ZONE, billingPath, INVOICE_TONES } from "./words";

export function InvoiceTable({
	organizationId,
	linkOf,
}: {
	organizationId: string;
	linkOf: (invoice: InvoiceSummary) => string;
}) {
	const t = useT(billingMessages);
	const locale = useLocale();
	const moment = useMoment(BILLING_ZONE);
	const invoices = useInfiniteQuery({
		queryKey: [KEY, "invoices", organizationId],
		networkMode: "always",
		initialPageParam: undefined as string | undefined,
		queryFn: ({ pageParam, signal }) =>
			apiFetch<InvoiceList>(billingPath(organizationId, "/invoices"), {
				query: { cursor: pageParam, limit: 12 },
				signal,
			}),
		getNextPageParam: (page) => page.nextCursor ?? undefined,
	});
	if (!invoices.data) {
		return invoices.isError ? (
			<ErrorState error={invoices.error} onRetry={() => void invoices.refetch()} />
		) : (
			<SkeletonRows count={3} />
		);
	}
	const items = invoices.data.pages.flatMap((page) => page.items);
	if (items.length === 0) return <p className="text-body text-ink-3">{t("invoicesNone")}</p>;
	return (
		<>
			<List label={t("invoices")}>
				{items.map((invoice) => (
					<ListRow
						key={invoice.id}
						to={linkOf(invoice)}
						title={t("month", { month: formatMonth(invoice.periodStart, locale) })}
						description={`${t("issuedOn")} ${moment.date(invoice.issuedMs)}`}
						trailing={
							<span className="flex flex-col items-end gap-1">
								<span className="text-body font-semibold tabular-nums">
									{formatMoney(invoice.totalMinor, invoice.currency, locale)}
								</span>
								<Badge tone={INVOICE_TONES[invoice.status]}>{t(`invoice_${invoice.status}`)}</Badge>
							</span>
						}
					/>
				))}
			</List>
			{invoices.hasNextPage && (
				<Button
					className="self-start"
					isBusy={invoices.isFetchingNextPage}
					onClick={() => void invoices.fetchNextPage()}>
					{t("more")}
				</Button>
			)}
		</>
	);
}
