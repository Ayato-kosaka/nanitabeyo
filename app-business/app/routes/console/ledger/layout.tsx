import { summarizeDay } from "@shared/domain/ledger/select";
import { Plus } from "lucide-react";
import { useMemo, useState } from "react";
import { Outlet, useLocation, useSearchParams } from "react-router";
import {
	ledgerMessages,
	ReservationForm,
	ReservationPanel,
	useLedgerDate,
	useNewReservation,
	useSelectedReservation,
} from "../../../features/ledger";
import { LedgerToolsProvider } from "../../../features/ledger/LedgerTools";
import { useT } from "../../../lib/i18n";
import { useStore } from "../../../lib/store";
import { navMessages } from "../../../nav/messages";
import { useLedgerDay, useNow } from "../../../offline";
import { TopBarSlot } from "../../../shell/TopBar";
import { Button, DateField, ErrorState, LinkTabs, SkeletonRows } from "../../../ui";

const VIEWS = [
	["ledgerList", "/list"],
	["timeline", ""],
	["floor", "/floor"],
	["calendar", "/calendar"],
] as const;

/** 台帳の 4 つの表示に共通の枠: 日付・組数・表示の切り替え・«予約を入れる»・右の詳細 */
export default function LedgerLayout() {
	const t = useT(ledgerMessages);
	const nav = useT(navMessages);
	const { store, can } = useStore();
	const { pathname } = useLocation();
	const [params] = useSearchParams();
	const { date, today, setDate } = useLedgerDate();
	const { state, error } = useLedgerDay(date);
	const nowMs = useNow();
	const [selectedId, select] = useSelectedReservation();
	const { draft, open, close } = useNewReservation();
	const [slot, setSlot] = useState<HTMLElement | null>(null);
	const summary = useMemo(() => (state ? summarizeDay(state) : null), [state]);
	const root = `/app/${store.id}/ledger`;
	const query = params.get("date") ? `?date=${date}` : "";
	const canWrite = can("reservation:write");
	return (
		<div className="flex h-full min-h-0 flex-col">
			<TopBarSlot>
				<div className="flex items-center gap-1 max-md:justify-between">
					<DateField value={date} today={today} onChange={setDate} size="title" />
					{summary && (
						<p data-testid="day-summary" className="px-1 whitespace-nowrap text-ink-3">
							{t("summary", { groups: summary.groups, covers: summary.covers })}
						</p>
					)}
				</div>
			</TopBarSlot>
			<div className="no-print flex h-tool shrink-0 items-center gap-2 border-b border-line bg-surface pr-2 pl-1">
				<LinkTabs
					label={nav("sectionNav")}
					className="h-full min-w-0 self-stretch"
					items={VIEWS.map(([label, path]) => ({
						to: `${root}${path}${query}`,
						label: nav(label),
						isActive: pathname.replace(/\/$/, "") === `${root}${path}`,
					}))}
				/>
				<div ref={setSlot} className="ml-auto flex items-center gap-2" />
				{canWrite && (
					<Button
						variant="primary"
						className="max-md:hidden"
						onClick={() => open()}
						icon={<Plus aria-hidden className="size-4" strokeWidth={2.5} />}>
						{t("newTitle")}
					</Button>
				)}
			</div>
			<div className="flex min-h-0 flex-1">
				<div className="min-w-0 flex-1 overflow-y-auto">
					{state ? (
						<LedgerToolsProvider value={slot}>
							<Outlet />
						</LedgerToolsProvider>
					) : error ? (
						<ErrorState error={error} onRetry={() => setDate(date)} />
					) : (
						<SkeletonRows count={10} />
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
			{state && draft && canWrite && (
				<ReservationForm state={state} nowMs={nowMs} draft={draft} onClose={close} onCreated={() => close()} />
			)}
		</div>
	);
}
