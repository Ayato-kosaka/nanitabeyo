import type { BillingDue, BillingOverview } from "@shared/contracts/billing";
import { useState } from "react";
import { useLocale, useT } from "../../lib/i18n";
import { formatDate, formatMonth } from "../../lib/time";
import {
	Badge,
	Button,
	DemoBadge,
	EmptyState,
	ErrorState,
	List,
	ListRow,
	Notice,
	Section,
	Sheet,
	showToast,
	SkeletonRows,
} from "../../ui";
import type { Organization } from "../org/OrgPage";
import { usePaymentsQuery, usePaymentsSend } from "../payments/api";
import { useMoney } from "../payments/money";
import { cardText } from "../payments/words";
import { Breakdown } from "./Breakdown";
import { CardSheet } from "./CardSheet";
import { ContactSheet } from "./ContactSheet";
import { InvoiceTable } from "./InvoiceTable";
import { billingMessages } from "./messages";
import { StoreContract } from "./StoreContract";
import { billingPath, CONTRACT_TONES } from "./words";

export function Billing({ organization }: { organization: Organization }) {
	const overview = usePaymentsQuery<BillingOverview>(billingPath(organization.id));
	if (!overview.data) {
		return overview.isError ? (
			<ErrorState error={overview.error} onRetry={() => void overview.refetch()} />
		) : (
			<SkeletonRows />
		);
	}
	return <Overview organization={organization} overview={overview.data} />;
}

function Overview({ organization, overview }: { organization: Organization; overview: BillingOverview }) {
	const t = useT(billingMessages);
	const locale = useLocale();
	const money = useMoney(overview.currency);
	const [opened, setOpened] = useState<"card" | "contact" | null>(null);
	const canWrite = organization.can("billing:write");
	const { stores, next, due, payment, contact, isOnHold, isMock } = overview;
	const contracted = stores.filter((store) => store.contract);
	const card = cardText(payment.brand, payment.last4);
	const needsCard = payment.method === "card" && payment.last4 === null;
	const hasPending = contracted.some((store) => (store.contract?.visits?.pendingVisits ?? 0) > 0);
	const sheets = (
		<>
			{opened === "card" && <CardSheet organizationId={organization.id} onClose={() => setOpened(null)} />}
			{opened === "contact" && (
				<ContactSheet organizationId={organization.id} contact={contact} onClose={() => setOpened(null)} />
			)}
		</>
	);
	return (
		<>
			{due && (
				<DueNotice
					organizationId={organization.id}
					due={due}
					canPay={canWrite && payment.method === "card"}
					onChangeCard={() => setOpened("card")}
				/>
			)}
			{contracted.length === 0 && <EmptyState title={t("none")} body={t("noneBody")} />}
			{next && (
				<Section title={t("nextTitle")} aside={isMock && <DemoBadge />}>
					<p className="text-figure font-bold tabular-nums">{money(next.totalMinor)}</p>
					<p className="max-w-[60ch] text-body text-ink-2">
						{next.totalMinor === 0
							? t("nextFree")
							: t(needsCard ? "nextNoCard" : "nextBody", {
									month: formatMonth(next.periodStart, locale),
									date: formatDate(next.issueOn, locale),
								})}
					</p>
					{hasPending && <p className="max-w-[60ch] text-note text-ink-3">{t("nextPending")}</p>}
					{isOnHold && <Notice tone="warn">{t("onHold")}</Notice>}
					{next.stores.length > 0 && <Breakdown {...next} currency={overview.currency} isFoldable />}
				</Section>
			)}
			{!next && isOnHold && (
				<div className="pb-8">
					<Notice tone="warn">{t("onHold")}</Notice>
				</div>
			)}
			{contracted.length > 0 && <Contracts organization={organization} overview={overview} />}
			<Section title={t("payment")} description={canWrite ? undefined : t("ownerOnly")}>
				<List label={t("payment")}>
					<ListRow
						title={t("method")}
						description={payment.method === "bank_transfer" ? t("bankTransfer") : (card ?? t("noCard"))}
						onClick={canWrite && payment.method === "card" ? () => setOpened("card") : undefined}
					/>
					<ListRow
						title={t("billingName")}
						description={contact.name ?? contact.defaultName}
						onClick={canWrite ? () => setOpened("contact") : undefined}
					/>
				</List>
			</Section>
			<Section title={t("invoices")} description={t("invoicesBody")}>
				<InvoiceTable organizationId={organization.id} linkOf={(invoice) => `?invoice=${invoice.id}`} />
			</Section>
			{sheets}
		</>
	);
}

/** 支払いの済んでいない請求。何をすればよいかと、台帳が止まらないことを同時に伝える */
function DueNotice({
	organizationId,
	due,
	canPay,
	onChangeCard,
}: {
	organizationId: string;
	due: BillingDue;
	canPay: boolean;
	onChangeCard: () => void;
}) {
	const t = useT(billingMessages);
	const locale = useLocale();
	const money = useMoney(due.currency);
	const { send, isBusy } = usePaymentsSend();
	const pay = async () => {
		const result = await send<BillingOverview>(
			"POST",
			billingPath(organizationId, `/invoices/${due.invoiceId}/pay`),
			{},
		);
		if (!result.ok) {
			if (result.error) showToast({ tone: "failed", message: result.error });
		} else if (result.data.due?.invoiceId === due.invoiceId) {
			showToast({ tone: "failed", message: t("payFailed") });
		} else {
			showToast({ message: t("paid") });
		}
	};
	const body = {
		month: t("month", { month: formatMonth(due.periodStart, locale) }),
		amount: money(due.totalMinor),
		date: formatDate(due.payBy, locale),
	};
	return (
		<div role="status" className="pb-8">
			<Notice
				tone="danger"
				title={t("dueTitle")}
				action={
					canPay && (
						<span className="flex flex-wrap gap-2 pt-1">
							<Button variant="primary" onClick={onChangeCard}>
								{due.problem === "no_card" ? t("addCard") : t("changeCard")}
							</Button>
							{due.problem !== "no_card" && (
								<Button isBusy={isBusy} onClick={() => void pay()}>
									{t("payNow")}
								</Button>
							)}
						</span>
					)
				}>
				<p>{t(due.isOverdue ? "overdueBody" : "dueBody", body)}</p>
				{due.problem && <p>{t(`problem_${due.problem}`)}</p>}
				<p>{t("dueSafe")}</p>
				{!canPay && <p>{t("ownerOnly")}</p>}
			</Notice>
		</div>
	);
}

function Contracts({ organization, overview }: { organization: Organization; overview: BillingOverview }) {
	const t = useT(billingMessages);
	const [openedId, setOpenedId] = useState<string | null>(null);
	const { stores, currency } = overview;
	const only = stores.length === 1 ? stores[0]! : null;
	const opened = stores.find((store) => store.storeId === openedId);
	if (only?.contract) {
		const { contract } = only;
		return (
			<Section
				title={only.name}
				aside={<Badge tone={CONTRACT_TONES[contract.status]}>{t(`status_${contract.status}`)}</Badge>}>
				<StoreContract organization={organization} storeId={only.storeId} contract={contract} currency={currency} />
			</Section>
		);
	}
	return (
		<Section title={t("contracts")}>
			<List label={t("contracts")}>
				{stores.map(({ storeId, name, contract }) => (
					<ListRow
						key={storeId}
						title={name}
						description={
							contract ? (
								<>
									{contract.planName}
									{contract.status !== "cancelled" &&
										contract.rules.map((rule) => (
											<span key={rule.rule} className="block">
												{rule.name}: {t(`rule_${rule.state}`, { n: rule.graceDaysLeft })}
											</span>
										))}
								</>
							) : (
								t("contractNone")
							)
						}
						trailing={
							contract && <Badge tone={CONTRACT_TONES[contract.status]}>{t(`status_${contract.status}`)}</Badge>
						}
						onClick={contract ? () => setOpenedId(storeId) : undefined}
					/>
				))}
			</List>
			{opened?.contract && (
				<Sheet isOpen onClose={() => setOpenedId(null)} title={opened.name}>
					<StoreContract
						organization={organization}
						storeId={opened.storeId}
						contract={opened.contract}
						currency={currency}
					/>
				</Sheet>
			)}
		</Section>
	);
}
