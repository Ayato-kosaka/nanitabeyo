import { ChevronLeft } from "lucide-react";
import { Link, useSearchParams } from "react-router";
import { Billing } from "../../../features/billing/Billing";
import { InvoiceView } from "../../../features/billing/InvoiceView";
import { billingMessages } from "../../../features/billing/messages";
import { OrgPage } from "../../../features/org/OrgPage";
import { useT } from "../../../lib/i18n";

/** 会社の契約・次回の請求の見込み・割引の条件・請求書。請求書 1 枚は `?invoice=` で開く */
export default function BillingScreen() {
	const t = useT(billingMessages);
	const [params] = useSearchParams();
	const invoiceId = params.get("invoice");
	return (
		<OrgPage title={t("title")} lead={invoiceId ? undefined : t("lead")} permission="billing:read" width="form">
			{(organization) =>
				invoiceId ? (
					<>
						<Link
							to="?"
							className="no-print -ml-1 inline-flex min-h-tap items-center gap-0.5 pb-3 font-semibold text-ink-3 hover-fine:text-ink">
							<ChevronLeft aria-hidden className="size-4" />
							{t("invoices")}
						</Link>
						<InvoiceView organizationId={organization.id} invoiceId={invoiceId} />
					</>
				) : (
					<Billing organization={organization} />
				)
			}
		</OrgPage>
	);
}
