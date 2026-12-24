import type { PaymentList, PaymentListItem } from "@shared/contracts/payments";
import { useInfiniteQuery } from "@tanstack/react-query";
import { useState } from "react";
import { apiFetch, storePath } from "../../lib/api";
import { useT } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import {
	Badge,
	Button,
	ChipGroup,
	EmptyState,
	ErrorState,
	LinkButton,
	Sheet,
	SkeletonRows,
	Table,
	type Column,
} from "../../ui";
import { KEY } from "./api";
import { paymentMessages } from "./messages";
import { useMoment, useMoney } from "./money";
import { ReservationPayment } from "./ReservationPayment";
import { TONES } from "./words";

type View = "todo" | "all";

/** 店で動いているお金の一覧。初めは «人が決めることが残っている» ものだけを出す */
export function MoneyList() {
	const t = useT(paymentMessages);
	const { store } = useStore();
	const moment = useMoment(store);
	const [view, setView] = useState<View>("todo");
	const [opened, setOpened] = useState<PaymentListItem | null>(null);
	const path = storePath(store.id, "/reservation-payments");
	const list = useInfiniteQuery({
		queryKey: [KEY, path, view],
		networkMode: "always",
		initialPageParam: undefined as string | undefined,
		queryFn: ({ pageParam, signal }) => apiFetch<PaymentList>(path, { query: { view, cursor: pageParam }, signal }),
		getNextPageParam: (page) => page.nextCursor ?? undefined,
	});
	const rows = list.data?.pages.flatMap((page) => page.items) ?? [];
	const todoCount = list.data?.pages[0]?.todoCount;
	const money = useMoney(rows[0]?.currency ?? "JPY");
	const nameOf = (row: PaymentListItem) => row.guestName ?? t("noName");
	const columns: Column<PaymentListItem>[] = [
		{ key: "guest", header: t("colGuest"), isTitle: true, cell: nameOf },
		{ key: "visit", header: t("colVisit"), cell: (row) => moment.visit(row.startMs) },
		{ key: "party", header: t("colParty"), cell: (row) => t("people", { n: row.partySize }) },
		{
			key: "status",
			header: t("colStatus"),
			cell: (row) => (
				<span className="inline-flex flex-wrap gap-1">
					<Badge tone={TONES[row.paymentStatus]}>{t(`badge_${row.paymentStatus}`)}</Badge>
					{row.isDisputed && <Badge tone="danger">{t("badgeDisputed")}</Badge>}
				</span>
			),
		},
		{ key: "held", header: t("colHeld"), align: "right", cell: (row) => money(row.heldMinor) },
		{
			key: "fee",
			header: t("colFee"),
			align: "right",
			cell: (row) => (row.feeMinor === null ? "—" : money(row.feeMinor)),
		},
	];
	return (
		<div className="flex flex-col gap-4">
			<ChipGroup<View>
				label={t("viewLabel")}
				value={view}
				onChange={setView}
				options={[
					{ value: "todo", label: todoCount ? `${t("viewTodo")} ${todoCount}` : t("viewTodo") },
					{ value: "all", label: t("viewAll") },
				]}
			/>
			{list.isPending ? (
				<SkeletonRows />
			) : !list.data ? (
				<ErrorState error={list.error} onRetry={() => void list.refetch()} />
			) : (
				<>
					<Table
						caption={t(view === "todo" ? "viewTodo" : "viewAll")}
						columns={columns}
						rows={rows}
						rowKey={(row) => row.reservationId}
						rowLabel={(row) => t("openRow", { name: nameOf(row) })}
						onRowClick={setOpened}
						empty={
							<EmptyState
								title={t(view === "todo" ? "todoEmptyTitle" : "allEmptyTitle")}
								body={t(view === "todo" ? "todoEmptyBody" : "allEmptyBody")}
							/>
						}
					/>
					{list.hasNextPage && (
						<Button className="self-center" isBusy={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>
							{t("more")}
						</Button>
					)}
				</>
			)}
			{opened && (
				<Sheet
					isOpen
					onClose={() => setOpened(null)}
					title={nameOf(opened)}
					description={`${moment.visit(opened.startMs)}・${t("people", { n: opened.partySize })}`}
					footer={
						<LinkButton to={`/app/${store.id}/reservations/${opened.reservationId}`}>{t("openReservation")}</LinkButton>
					}>
					<ReservationPayment reservationId={opened.reservationId} />
				</Sheet>
			)}
		</div>
	);
}
