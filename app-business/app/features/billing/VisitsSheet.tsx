import type { BillingVisitList, BillingVisitRow } from "@shared/contracts/billing";
import { addDays } from "@shared/domain/serviceDate";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useState } from "react";
import { useLocale, useT } from "../../lib/i18n";
import { formatDate, formatMonth } from "../../lib/time";
import {
	Badge,
	type BadgeTone,
	EmptyState,
	ErrorState,
	IconButton,
	List,
	ListRow,
	Sheet,
	SkeletonRows,
} from "../../ui";
import { usePaymentsQuery } from "../payments/api";
import { billingMessages } from "./messages";
import { billingPath } from "./words";

const TONES: Readonly<Record<BillingVisitRow["state"], BadgeTone>> = {
	credited: "ok",
	pending: "neutral",
	review: "warn",
	excluded: "neutral",
};

/** クーポンの来店 1 組ずつの判定。対象外には必ず理由を付ける */
export function VisitsSheet({
	organizationId,
	storeId,
	onClose,
}: {
	organizationId: string;
	storeId: string;
	onClose: () => void;
}) {
	const t = useT(billingMessages);
	const locale = useLocale();
	const [month, setMonth] = useState<string | undefined>();
	const visits = usePaymentsQuery<BillingVisitList>(billingPath(organizationId, `/visits/${storeId}`), {
		query: { month },
	});
	const shown = month ?? visits.data?.month;
	const move = (days: number) => shown && setMonth(`${addDays(shown, days).slice(0, 7)}-01`);
	return (
		<Sheet
			isOpen
			onClose={onClose}
			title={shown ? t("visitsSheet", { month: formatMonth(shown, locale) }) : t("visitsTitle")}
			headerAside={
				<span className="flex">
					<IconButton label={t("prevMonth")} onClick={() => move(-1)}>
						<ChevronLeft aria-hidden className="size-5" />
					</IconButton>
					<IconButton label={t("nextMonth")} onClick={() => move(31)}>
						<ChevronRight aria-hidden className="size-5" />
					</IconButton>
				</span>
			}>
			<p className="pb-3 text-body text-ink-2">{t("visitsSheetBody")}</p>
			{visits.data ? (
				visits.data.items.length === 0 ? (
					<EmptyState title={t("visitsNone")} />
				) : (
					<List label={t("visitsTitle")}>
						{visits.data.items.map((visit) => (
							<ListRow
								key={visit.useId}
								title={`${formatDate(visit.serviceDate, locale)} ${t("visitParty", { n: visit.partySize })}`}
								description={
									<>
										{visit.couponTitle}
										{visit.reason && <span className="block text-ink-2">{t(`reason_${visit.reason}`)}</span>}
									</>
								}
								trailing={<Badge tone={TONES[visit.state]}>{t(`visit_${visit.state}`)}</Badge>}
							/>
						))}
					</List>
				)
			) : visits.isError ? (
				<ErrorState error={visits.error} onRetry={() => void visits.refetch()} />
			) : (
				<SkeletonRows />
			)}
		</Sheet>
	);
}
