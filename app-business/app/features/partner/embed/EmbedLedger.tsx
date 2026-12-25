import { Plus } from "lucide-react";
import { useMemo, useState } from "react";
import { Navigate, useSearchParams } from "react-router";
import { useT } from "../../../lib/i18n";
import { useStore } from "../../../lib/store";
import { navMessages } from "../../../nav/messages";
import { useLedger, useLedgerDay, useNow } from "../../../offline";
import FloorScreen from "../../../routes/console/ledger/floor";
import ListScreen from "../../../routes/console/ledger/list";
import TimelineScreen from "../../../routes/console/ledger/timeline";
import { DateField, ErrorState, LinkButton, LinkTabs, SkeletonRows } from "../../../ui";
import {
	bookedOf,
	ledgerMessages,
	ReservationPanel,
	useIsPhone,
	useLedgerDate,
	useNewReservation,
	useSelectedReservation,
} from "../../ledger";
import { LedgerToolsProvider } from "../../ledger/LedgerTools";
import { embedMessages } from "./messages";

const VIEWS = [
	["list", "ledgerList", ListScreen],
	["timeline", "timeline", TimelineScreen],
	["floor", "floor", FloorScreen],
] as const;

/** POS の画面の中の台帳。表示は店舗の台帳と同じ部品で、狭い枠ではリストから始める */
export function EmbedLedger() {
	const t = useT(ledgerMessages);
	const nav = useT(navMessages);
	const own = useT(embedMessages);
	const { can } = useStore();
	const ledger = useLedger();
	const nowMs = useNow();
	const isNarrow = useIsPhone();
	const [params] = useSearchParams();
	const { date, today, setDate } = useLedgerDate();
	const { state, error } = useLedgerDay(date);
	const [selectedId, select] = useSelectedReservation();
	const { draft } = useNewReservation();
	const [slot, setSlot] = useState<HTMLElement | null>(null);
	const summary = useMemo(() => (state ? bookedOf(state) : null), [state]);
	const requested = params.get("view") ?? (isNarrow ? "list" : "timeline");
	const [view, , Screen] = VIEWS.find(([key]) => key === requested) ?? VIEWS[0];
	const day: Record<string, string> = date === today ? {} : { date };
	const newPath = (at: Record<string, string>) => `/embed/reservations/new?${new URLSearchParams({ ...day, ...at })}`;
	if (draft) {
		// 登録は 1 枚の画面だけで行う。オフラインになっても、入力した内容を残せるように
		const at = {
			...(draft.tableId ? { table: draft.tableId } : {}),
			...(draft.minute === null ? {} : { at: String(draft.minute) }),
		};
		return <Navigate to={newPath(at)} replace />;
	}
	return (
		<div className="app-viewport flex flex-col">
			<header className="flex shrink-0 flex-wrap items-center gap-x-2 border-b border-line bg-surface px-1">
				<h1 className="sr-only">{own("ledger")}</h1>
				<DateField value={date} today={today} onChange={setDate} size="title" />
				{summary && (
					<p className="whitespace-nowrap text-ink-3 max-sm:hidden">
						{t("summary", { groups: summary.groups, covers: summary.covers })}
						{summary.walkIns.groups > 0 && (
							<span className="ml-2.5 max-lg:sr-only">{t("walkInSummary", summary.walkIns)}</span>
						)}
					</p>
				)}
				<div ref={setSlot} className="ml-auto flex items-center gap-2 max-lg:hidden" />
				{can("reservation:write") && (
					<LinkButton
						variant="primary"
						to={newPath({})}
						className="my-1.5 mr-1 max-lg:ml-auto"
						icon={<Plus aria-hidden className="size-4" strokeWidth={2.5} />}>
						{t("newTitle")}
					</LinkButton>
				)}
				<LinkTabs
					label={own("viewSwitch")}
					className="basis-full"
					items={VIEWS.map(([key, label]) => ({
						to: `/embed/ledger?${new URLSearchParams({ ...day, view: key })}`,
						label: nav(label),
						isActive: key === view,
					}))}
				/>
			</header>
			<div className="flex min-h-0 flex-1">
				<div className="min-w-0 flex-1 overflow-y-auto">
					{state ? (
						<LedgerToolsProvider value={slot}>
							<Screen />
						</LedgerToolsProvider>
					) : error ? (
						<ErrorState error={error} onRetry={() => void ledger.load(date)} />
					) : (
						<SkeletonRows count={8} />
					)}
				</div>
				{state && selectedId && (
					<ReservationPanel
						key={selectedId}
						state={state}
						reservationId={selectedId}
						nowMs={nowMs}
						onClose={() => select(null)}
					/>
				)}
			</div>
		</div>
	);
}
