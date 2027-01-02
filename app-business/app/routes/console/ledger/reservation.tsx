import { useQuery } from "@tanstack/react-query";
import { useEffect } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router";
import { ledgerMessages, ReservationDetail, useLedgerDate } from "../../../features/ledger";
import { useT } from "../../../lib/i18n";
import { useStore } from "../../../lib/store";
import { useLedger, useLedgerDay, useLedgerReads, useNow } from "../../../offline";
import { EmptyState, ErrorState, LinkButton, Page, SkeletonRows } from "../../../ui";

/** 予約 1 件。日の分からないリンク（受付管理・顧客・知らせ）から来たときは、先にどの日かを引く */
export default function ReservationScreen() {
	const t = useT(ledgerMessages);
	const { reservationId = "" } = useParams();
	const [params, setParams] = useSearchParams();
	const navigate = useNavigate();
	const { store } = useStore();
	const { date } = useLedgerDate();
	const ledger = useLedger();
	const reads = useLedgerReads();
	const { state, error } = useLedgerDay(date);
	const nowMs = useNow();
	const row = state?.reservations[reservationId];
	const isMissing = state !== null && !row;
	const found = useQuery({
		queryKey: ["ledger", store.id, "find", reservationId],
		queryFn: ({ signal }) => reads.detailOf(reservationId, signal),
		enabled: isMissing,
		retry: false,
	});
	const foundDate = found.data?.serviceDate;
	useEffect(() => {
		if (isMissing && foundDate && foundDate !== params.get("date")) setParams({ date: foundDate }, { replace: true });
	}, [isMissing, foundDate, params, setParams]);

	if (row && state) {
		return (
			<ReservationDetail
				key={row.id}
				state={state}
				row={row}
				nowMs={nowMs}
				onMoved={(next) => void navigate(`/app/${store.id}/reservations/${row.id}?date=${next}`, { replace: true })}
			/>
		);
	}
	const isLooking = state === null || (isMissing && (found.isPending || (foundDate && foundDate !== date)));
	return (
		<Page title={t("detailTitle")} backTo={{ to: `/app/${store.id}/ledger`, label: t("backToLedger") }}>
			{!state && error ? (
				<ErrorState error={error} onRetry={() => void ledger.load(date)} />
			) : isLooking ? (
				<SkeletonRows count={6} />
			) : (
				<EmptyState
					title={t("reservationGone")}
					body={t("reservationGoneBody")}
					action={<LinkButton to={`/app/${store.id}/ledger/list`}>{t("openList")}</LinkButton>}
				/>
			)}
		</Page>
	);
}
