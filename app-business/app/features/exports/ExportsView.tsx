import {
	EXPORT_KINDS,
	EXPORT_PERMISSIONS,
	type ExportHistory,
	type ExportKind,
	type ExportRecord,
	hasExportPeriod,
} from "@shared/contracts/exports";
import { useInfiniteQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useSearchParams } from "react-router";
import { apiFetch, storePath } from "../../lib/api";
import { useLocale, useT } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { formatDateShort, formatMoment } from "../../lib/time";
import { permissionMessages } from "../../nav/messages";
import { Button, ErrorState, Page, Section, SkeletonRows, Table, type Column } from "../../ui";
import { ExportDialog } from "./ExportDialog";
import { exportKindMessages, exportMessages, recordKindMessages } from "./messages";

const PERSONAL: readonly ExportKind[] = ["reservations_with_guests", "guests"];

export function ExportsView() {
	const t = useT(exportMessages);
	const kindText = useT(exportKindMessages);
	const permission = useT(permissionMessages);
	const { can, store } = useStore();
	const [params] = useSearchParams();
	const [opened, setOpened] = useState<ExportKind | null>(null);
	// 予約の分析・掲載実績で見ていた期間を、ダウンロードの初期値にする
	const [from, to] = [params.get("from"), params.get("to")];
	const period = from && to ? { from, to } : null;
	return (
		<Page
			title={t("title")}
			lead={t("lead")}
			backTo={{
				to: `/app/${store.id}/analytics/reservations${period ? `?${new URLSearchParams(period)}` : ""}`,
				label: t("back"),
			}}>
			<div className="flex max-w-[960px] flex-col">
				<Section title={t("choose")}>
					<ul className="divide-y divide-line border-y border-line">
						{EXPORT_KINDS.map((kind) => {
							const needed = EXPORT_PERMISSIONS[kind];
							return (
								<li key={kind} className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3">
									<div className="min-w-[min(100%,16rem)] flex-1">
										<h3 className="text-body font-bold">{kindText(kind)}</h3>
										<p className="text-note text-ink-3">{kindText(`${kind}_body`)}</p>
									</div>
									{can(needed) ? (
										<Button aria-label={`${kindText(kind)}: ${t("open")}`} onClick={() => setOpened(kind)}>
											{t("open")}
										</Button>
									) : (
										<p className="text-note text-ink-3">{t("noPermission", { permission: permission(needed) })}</p>
									)}
								</li>
							);
						})}
					</ul>
				</Section>
				<History />
			</div>
			{opened && (
				<ExportDialog
					kind={opened}
					period={period}
					hasPeriod={hasExportPeriod(opened)}
					isPersonal={PERSONAL.includes(opened)}
					onClose={() => setOpened(null)}
				/>
			)}
		</Page>
	);
}

function History() {
	const t = useT(exportMessages);
	const kindText = useT(recordKindMessages);
	const locale = useLocale();
	const { store } = useStore();
	const { data, error, refetch, hasNextPage, fetchNextPage, isFetchingNextPage } = useInfiniteQuery({
		queryKey: ["exports", store.id],
		networkMode: "always",
		refetchOnReconnect: true,
		initialPageParam: null as string | null,
		getNextPageParam: (page: ExportHistory) => page.nextCursor,
		queryFn: ({ signal, pageParam }) =>
			apiFetch<ExportHistory>(storePath(store.id, "/exports"), { query: { cursor: pageParam }, signal }),
	});
	const rows = data?.pages.flatMap((page) => page.items) ?? [];
	const columns: Column<ExportRecord>[] = [
		{
			key: "at",
			header: t("at"),
			cell: (row) => formatMoment(row.createdMs, "", store, locale),
		},
		{ key: "kind", header: t("kind"), isTitle: true, cell: (row) => kindText(row.kind) },
		{
			key: "period",
			header: t("period"),
			cell: (row) =>
				row.from && row.to
					? t("range", { from: formatDateShort(row.from, locale), to: formatDateShort(row.to, locale) })
					: t("wholePeriod"),
		},
		{ key: "rows", header: t("rows"), align: "right", cell: (row) => row.rowCount.toLocaleString("en-US") },
		{ key: "who", header: t("who"), cell: (row) => row.memberName ?? t("unknownMember") },
		{ key: "why", header: t("why"), cell: (row) => <span className="break-words">{row.reason}</span> },
	];
	return (
		<Section title={t("history")} description={t("historyNote")}>
			{error && !data ? (
				<ErrorState error={error} onRetry={() => void refetch()} />
			) : !data ? (
				<SkeletonRows count={4} />
			) : (
				<>
					<Table
						caption={t("history")}
						columns={columns}
						rows={rows}
						rowKey={(row) => row.id}
						empty={<p className="border-y border-line py-3 text-body text-ink-3">{t("historyEmpty")}</p>}
					/>
					{hasNextPage && (
						<Button className="self-start" isBusy={isFetchingNextPage} onClick={() => void fetchNextPage()}>
							{t("more")}
						</Button>
					)}
				</>
			)}
		</Section>
	);
}
