import { CalendarOff, Ellipsis, Footprints, ListOrdered, MoveRight, NotebookPen, Plus, Printer } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import { Link, Outlet, useLocation, useNavigate, useSearchParams } from "react-router";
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
import { bulkMessages } from "../../../features/ledger/bulk/messages";
import { MoveManySheet } from "../../../features/ledger/bulk/MoveManySheet";
import { NotesStrip } from "../../../features/ledger/notes/NotesStrip";
import { ReturnedChanges } from "../../../features/ledger/ReturnedChanges";
import { queueOf } from "../../../features/ledger/waitlist/estimate";
import { seatNowMessages } from "../../../features/ledger/walkin/messages";
import { SeatNowSheet } from "../../../features/ledger/walkin/SeatNowSheet";
import { cx } from "../../../lib/cx";
import { useT } from "../../../lib/i18n";
import { useStore } from "../../../lib/store";
import { useMediaQuery } from "../../../lib/useMediaQuery";
import { navMessages } from "../../../nav/messages";
import { useLedger, useLedgerDay, useNow } from "../../../offline";
import { TopBarSlot } from "../../../shell/TopBar";
import {
	Button,
	DateField,
	ErrorState,
	IconButton,
	LinkButton,
	LinkTabs,
	Menu,
	SkeletonRows,
	type MenuItem,
} from "../../../ui";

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
	const walkIn = useT(seatNowMessages);
	const bulk = useT(bulkMessages);
	const navigate = useNavigate();
	const [sheet, setSheet] = useState<"walk_in" | "move_many" | null>(null);
	const isToday = date === today;
	const isWide = useMediaQuery("(min-width: 80rem)");
	// 1280px のノートパソコンでは、4 つのタブと操作を切らずに 1 段へ収めるため、件数の内訳を減らす
	const hasRoom = useMediaQuery("(min-width: 90rem)");
	const hasSpace = useMediaQuery("(min-width: 100rem)");
	const waiting = useMemo(() => (state && isToday ? queueOf(state).length : 0), [state, isToday]);
	const screen = (key: string, label: string, icon: ReactNode, description?: string): MenuItem => ({
		key,
		label,
		icon,
		description,
		onSelect: () => void navigate(`/app/${store.id}/${key}?date=${date}`),
	});
	const icon = { "aria-hidden": true, className: "size-5" } as const;
	const canWalkIn = canWrite && isToday && state !== null && state !== undefined;
	const more: { items: MenuItem[] }[] = [
		{
			items: [
				...(canWalkIn
					? [
							{
								key: "walk_in",
								label: walkIn("entry"),
								icon: <Footprints {...icon} />,
								onSelect: () => setSheet("walk_in"),
							},
						]
					: []),
				...(canWrite
					? [
							screen(
								"waitlist",
								nav("waitlist"),
								<ListOrdered {...icon} />,
								waiting > 0 ? t("waitingCount", { n: waiting }) : undefined,
							),
						]
					: []),
				...(can("seating:write") && canWrite && state
					? [
							{
								key: "move_many",
								label: bulk("title"),
								icon: <MoveRight {...icon} />,
								onSelect: () => setSheet("move_many"),
							},
						]
					: []),
			],
		},
		{
			items: [
				screen("notes", nav("notes"), <NotebookPen {...icon} />),
				screen("availability", nav("availability"), <CalendarOff {...icon} />),
				screen("print", nav("print"), <Printer {...icon} />),
			],
		},
	].filter((group) => group.items.length > 0);
	const day = (
		<div className="flex items-center gap-1 max-md:justify-between">
			<div className="shrink-0">
				<DateField value={date} today={today} onChange={setDate} size="title" />
			</div>
			{summary && (
				<p
					data-testid="day-summary"
					// «今日» のボタンが出ている日は、幅 820px 未満では横に入りきらない。組数は一覧の見出しにもある
					className={cx(
						"px-1 whitespace-nowrap text-ink-3 max-[379px]:text-sub max-[359px]:hidden xl:text-ink",
						// #2367 iPad の縦では、組数と人数を 2 段にし、店舗名と受付状況の幅を残す
						"md:max-lg:w-min md:max-lg:text-sub md:max-lg:leading-[15px] md:max-lg:break-keep md:max-lg:wrap-normal md:max-lg:whitespace-normal",
						date !== today && "max-[819px]:hidden",
					)}>
					{t("summary", { groups: summary.groups, covers: summary.covers })}
					{summary.walkIns.groups > 0 && (
						// 組数と人数は予約だけの数。横に余裕の無い画面では、ウォークインの数を «リスト» の見出しで読む
						<span className={cx("ml-2.5", !hasSpace && "sr-only")}>{t("walkInSummary", summary.walkIns)}</span>
					)}
					{hasRoom && seating && seating.loose > 0 && (
						<Link
							to={seatingLink}
							className="relative ml-2 font-bold text-alert after:absolute after:-inset-x-1 after:-inset-y-2 hover-fine:underline">
							{t("looseCount", { n: seating.loose })}
						</Link>
					)}
				</p>
			)}
		</div>
	);
	return (
		<div className="relative flex h-full min-h-0 flex-col">
			{/* 画面では選択中のタブが見出しを兼ねる。読み上げの見出し移動でも、どの表示かが分かるようにする */}
			<h1 className="sr-only">{`${nav("ledger")}・${nav(VIEWS.find(([, path]) => isAt(path))?.[0] ?? "timeline")}`}</h1>
			{!isWide && <TopBarSlot>{day}</TopBarSlot>}
			<div className="no-print flex h-tool shrink-0 items-center gap-2 border-b border-line bg-surface pr-2 pl-3 xl:pr-4 xl:pl-4 max-[379px]:pl-3.5">
				{/* 横に余裕がある画面では、日付と件数を台帳の行に置く。狭い画面では上部バーに移し、この行を 1 段に収める */}
				{isWide && <div className="mr-2 -ml-2 min-[100rem]:mr-4">{day}</div>}
				<LinkTabs
					label={nav("sectionNav")}
					className="h-full min-w-0 self-stretch gap-6! max-[90rem]:gap-4! max-md:flex-1 max-md:gap-2! max-md:[&_a]:px-1 max-[379px]:[&_a]:px-0.5!"
					items={VIEWS.map(([label, path]) => ({
						to: `${root}${path}${query}`,
						label: nav(label),
						isActive: isAt(path),
					}))}
				/>
				<div ref={setSlot} className="ml-auto flex items-center gap-2 max-md:hidden" />
				{seating && !isCalendar && (
					<LinkButton to={seatingLink} variant="quiet" className="px-3 max-lg:px-1.5 max-md:hidden">
						{t("seatingEntry")}
						{(seating.isWaiting || seatingCount > 0) && (
							<span className="rounded-full bg-warn-tint px-2 text-note font-bold text-warn">
								{seating.isWaiting ? t("seatingUnread") : t("seatingCount", { n: seatingCount })}
							</span>
						)}
					</LinkButton>
				)}
				{canWalkIn && !isCalendar && (
					<Button variant="secondary" className="px-3 max-[1100px]:hidden" onClick={() => setSheet("walk_in")}>
						{walkIn("entryShort")}
						{waiting > 0 && (
							<span className="rounded-full bg-surface-3 px-2 text-note font-bold">
								{hasRoom ? (
									t("waitingShort", { n: waiting })
								) : (
									<span aria-label={t("waitingShort", { n: waiting })}>{waiting}</span>
								)}
							</span>
						)}
					</Button>
				)}
				{canWrite && (
					<Button
						variant="primary"
						className="max-md:hidden max-lg:px-3"
						onClick={() => open()}
						icon={<Plus aria-hidden className="size-4 max-lg:hidden" strokeWidth={2.5} />}>
						{nav("newReservation")}
					</Button>
				)}
				<Menu
					label={t("moreTools")}
					align="end"
					trigger={
						<IconButton label={t("moreTools")}>
							<Ellipsis aria-hidden className="size-5" />
						</IconButton>
					}
					groups={more}
				/>
			</div>
			<ReturnedChanges />
			{isToday && <NotesStrip date={date} />}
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
					<LinkButton
						variant="quiet"
						to={seatingLink}
						className="text-link! hover-fine:underline hover-fine:underline-offset-4">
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
			{sheet === "walk_in" && canWalkIn && (
				<SeatNowSheet
					state={state}
					nowMs={nowMs}
					onClose={() => setSheet(null)}
					onQueue={(partySize) => void navigate(`/app/${store.id}/waitlist?date=${date}&tab=walk_in&add=${partySize}`)}
				/>
			)}
			{sheet === "move_many" && state && <MoveManySheet state={state} nowMs={nowMs} onClose={() => setSheet(null)} />}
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
