import { Plus } from "lucide-react";
import { useMemo, useState } from "react";
import { Outlet, useLocation, useSearchParams } from "react-router";
import {
	bookedOf,
	ledgerMessages,
	ReservationForm,
	ReservationPanel,
	seatingTodo,
	useLedgerDate,
	useNewReservation,
	useSelectedReservation,
} from "../../../features/ledger";
import { LedgerToolsProvider } from "../../../features/ledger/LedgerTools";
import { ReturnedChanges } from "../../../features/ledger/ReturnedChanges";
import { cx } from "../../../lib/cx";
import { useT } from "../../../lib/i18n";
import { useStore } from "../../../lib/store";
import { navMessages } from "../../../nav/messages";
import { useLedger, useLedgerDay, useNow } from "../../../offline";
import { TopBarSlot } from "../../../shell/TopBar";
import { Button, DateField, ErrorState, LinkButton, LinkTabs, SkeletonRows } from "../../../ui";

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
	const ledger = useLedger();
	const { state, error } = useLedgerDay(date);
	const nowMs = useNow();
	const [selectedId, select] = useSelectedReservation();
	const { draft, open, close } = useNewReservation();
	const [slot, setSlot] = useState<HTMLElement | null>(null);
	const summary = useMemo(() => (state ? bookedOf(state) : null), [state]);
	const root = `/app/${store.id}/ledger`;
	const query = params.get("date") ? `?date=${date}` : "";
	const canWrite = can("reservation:write");
	const isAt = (path: string) => pathname.replace(/\/$/, "") === `${root}${path}`;
	const isCalendar = isAt("/calendar");
	const seating = useMemo(() => (state && can("seating:write") ? seatingTodo(state) : null), [state, can]);
	const seatingCount = seating ? seating.loose + seating.changed : 0;
	const seatingLink = `/app/${store.id}/seating?date=${date}`;
	return (
		<div className="flex h-full min-h-0 flex-col">
			<TopBarSlot>
				<div className="flex items-center gap-1 max-md:justify-between">
					<div className="shrink-0">
						<DateField value={date} today={today} onChange={setDate} size="title" />
					</div>
					{summary && (
						<p
							data-testid="day-summary"
							// スマホで «今日» のボタンが出ている日は、横に入りきらない。組数は一覧の見出しにもある
							className={cx("px-1 whitespace-nowrap text-ink-3", date !== today && "max-md:hidden")}>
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
						isActive: isAt(path),
					}))}
				/>
				<div ref={setSlot} className="ml-auto flex items-center gap-2 max-md:hidden" />
				{seating && !isCalendar && (
					<LinkButton to={seatingLink} variant="quiet" className="px-3 max-md:hidden">
						{t("seatingEntry")}
						{(seating.isWaiting || seatingCount > 0) && (
							<span className="rounded-full bg-warn-tint px-2 text-note font-bold text-warn">
								{seating.isWaiting ? t("seatingUnread") : t("seatingCount", { n: seatingCount })}
							</span>
						)}
					</LinkButton>
				)}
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
			<ReturnedChanges />
			{seating && !isCalendar && (seating.isWaiting || seatingCount > 0) && (
				<div
					data-testid="seating-strip"
					className="no-print flex min-h-12 items-center gap-3 border-b border-line bg-surface-2 pl-4 md:hidden">
					<p className="min-w-0 flex-1 text-note font-semibold">
						{seating.isWaiting
							? t("seatingWaiting")
							: seating.changed > 0
								? t("seatingChanged", { n: seating.changed })
								: t("seatingLoose", { n: seating.loose })}
					</p>
					<LinkButton variant="quiet" to={seatingLink} className="underline underline-offset-4">
						{t("seatingLook")}
					</LinkButton>
				</div>
			)}
			<div className="flex min-h-0 flex-1">
				<div className="min-w-0 flex-1 overflow-y-auto">
					{state ? (
						<LedgerToolsProvider value={slot}>
							<Outlet />
						</LedgerToolsProvider>
					) : error ? (
						<ErrorState error={error} onRetry={() => void ledger.load(date)} />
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
			{draft && canWrite && (
				<ReservationForm
					date={date}
					draft={draft}
					onClose={close}
					onCreated={() => close()}
					onOpenReservation={(id, day) => {
						close();
						if (day !== date) setDate(day);
						select(id);
					}}
				/>
			)}
		</div>
	);
}
