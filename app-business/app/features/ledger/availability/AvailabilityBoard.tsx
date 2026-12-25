import type { RejectReason } from "@shared/domain/availability";
import type { LedgerState } from "@shared/domain/ledger/types";
import { toInstant } from "@shared/domain/serviceDate";
import { useMemo, useState } from "react";
import { cx } from "../../../lib/cx";
import { useT } from "../../../lib/i18n";
import { useStore } from "../../../lib/store";
import { formatMinute, formatTime } from "../../../lib/time";
import { Button, EmptyState, LinkButton, Notice, Section, SkeletonRows, Stepper } from "../../../ui";
import { useComputed } from "../compute/useComputed";
import { useLedgerActions } from "../useLedgerActions";
import type { AvailabilityInput, AvailabilityRow, Cell } from "./grid";
import { availabilityMessages } from "./messages";
import { WebStops } from "./WebStops";

const MINUTE = 60_000;

export function AvailabilityBoard({ state, nowMs, isToday }: { state: LedgerState; nowMs: number; isToday: boolean }) {
	const t = useT(availabilityMessages);
	const { store, can } = useStore();
	const minute = Math.floor(nowMs / MINUTE) * MINUTE;
	if (!state.settings.webEnabled) {
		return (
			<EmptyState
				title={t("off")}
				body={t("offBody")}
				action={
					can("store_profile:write") && (
						<LinkButton to={`/app/${store.id}/settings/reception`}>{t("offLink")}</LinkButton>
					)
				}
			/>
		);
	}
	return (
		<>
			<div className={cx("grid gap-x-4 gap-y-5", isToday && "lg:grid-cols-2")}>
				{isToday && <ReceptionNow state={state} nowMs={minute} />}
				<WebStops state={state} nowMs={minute} />
			</div>
			<Slots state={state} nowMs={minute} isToday={isToday} />
		</>
	);
}

/** 混雑したときの一時停止。止めたままにならないよう、再開の時刻が必ず決まっている */
function ReceptionNow({ state, nowMs }: { state: LedgerState; nowMs: number }) {
	const t = useT(availabilityMessages);
	const { can } = useStore();
	const { run } = useLedgerActions(state.serviceDate);
	const { dayEndHour, webPausedUntilMs } = state.settings;
	const isPaused = webPausedUntilMs !== null && webPausedUntilMs > nowMs;
	const closeMs = toInstant(state.serviceDate, dayEndHour * 60, state.timeZone).getTime();
	const pause = (untilMs: number | null) =>
		void run({ type: "reception.pause", untilMs }, { done: t(untilMs === null ? "resumedDone" : "pausedDone") });
	return (
		<Section title={t("now")} description={t("pauseNote")}>
			<div className="flex flex-wrap items-center gap-x-4 gap-y-3" data-testid="reception-now">
				<p className="flex items-center gap-2 font-semibold" role="status">
					<span aria-hidden className={cx("size-2.5 rounded-full", isPaused ? "bg-warn-line" : "bg-ok")} />
					{isPaused ? t("pausedUntil", { time: formatTime(webPausedUntilMs, state.timeZone, dayEndHour) }) : t("open")}
				</p>
				{can("reception:pause") && (
					<div className="flex flex-wrap gap-2">
						{isPaused ? (
							<Button onClick={() => pause(null)}>{t("resume")}</Button>
						) : (
							<>
								<Button onClick={() => pause(nowMs + 30 * MINUTE)}>{t("pause30")}</Button>
								<Button onClick={() => pause(nowMs + 60 * MINUTE)}>{t("pause60")}</Button>
								<Button onClick={() => pause(closeMs)}>{t("pauseToday")}</Button>
							</>
						)}
					</div>
				)}
			</div>
		</Section>
	);
}

type CellKey = keyof (typeof availabilityMessages)["ja"];
const REASONS: Partial<Record<RejectReason, CellKey>> = {
	full: "full",
	web_closed: "stoppedCell",
	too_late: "closedCell",
	arrival_limit: "groupsCell",
	concurrent_limit: "coversCell",
	no_table_for_party: "noTableCell",
};

function Slots({ state, nowMs, isToday }: { state: LedgerState; nowMs: number; isToday: boolean }) {
	const t = useT(availabilityMessages);
	const { webMinParty, webMaxParty } = state.settings;
	const [partySize, setPartySize] = useState(Math.min(Math.max(2, webMinParty), webMaxParty));
	const args = useMemo((): [AvailabilityInput] => [{ nowMs, partySize }], [nowMs, partySize]);
	const { answer } = useComputed("availability", state, args);
	const grid = answer?.result;
	const party = answer?.args[0].partySize ?? partySize;
	const names = new Map(state.periods.map((period) => [period.id, period.name]));
	const periodIds = [...new Set(grid?.rows.map((row) => row.periodId))];
	return (
		<Section
			title={t("slots")}
			description={t("slotsNote", { n: party })}
			aside={
				<Stepper
					label={t("party")}
					unit={t("partyUnit")}
					value={partySize}
					min={webMinParty}
					max={webMaxParty}
					onChange={setPartySize}
				/>
			}>
			{!grid ? (
				<SkeletonRows count={6} />
			) : grid.rows.length === 0 ? (
				<Notice>{t(grid.dayReason === "closed_day" ? "dayClosed" : isToday ? "dayEnded" : "dayNone")}</Notice>
			) : (
				periodIds.map((periodId) => (
					<SlotTable
						key={periodId}
						caption={names.get(periodId) ?? ""}
						columns={grid.columns}
						rows={grid.rows.filter((row) => row.periodId === periodId)}
					/>
				))
			)}
		</Section>
	);
}

function SlotTable({
	caption,
	columns,
	rows,
}: {
	caption: string;
	columns: readonly { id: string | null; name: string | null }[];
	rows: readonly AvailabilityRow[];
}) {
	const t = useT(availabilityMessages);
	return (
		// 席種が多い店では横に送る。時刻の列は左に残す
		<div data-flush className="overflow-x-auto" tabIndex={0} role="region" aria-label={caption}>
			<table data-testid="slots" className="w-full border-collapse text-left">
				<caption className="border-b border-line-row px-[18px] py-2.5 text-left font-bold max-md:px-4">{caption}</caption>
				<thead>
					<tr className="border-b border-line bg-surface-2 text-sub text-ink-3">
						<th scope="col" className="sticky left-0 z-10 bg-surface-2 py-2.5 pr-3 pl-[18px] font-semibold max-md:pl-4">
							{t("time")}
						</th>
						<th scope="col" className="px-3 py-2.5 font-semibold whitespace-nowrap">
							{t("booked")}
						</th>
						<th scope="col" className="px-3 py-2.5 font-semibold whitespace-nowrap">
							{t("web")}
						</th>
						{columns.map((column) => (
							<th key={column.id} scope="col" className="px-3 py-2.5 font-semibold whitespace-nowrap">
								{column.name ?? t("total")}
							</th>
						))}
					</tr>
				</thead>
				<tbody className="divide-y divide-line-row">
					{rows.map((row) => (
						<tr key={row.minute}>
							<th scope="row" className="sticky left-0 z-10 bg-surface py-2.5 pr-3 pl-[18px] font-bold max-md:pl-4">
								{formatMinute(row.minute)}
							</th>
							<td className="px-3 py-2.5 whitespace-nowrap text-ink-2">
								{row.groups > 0 ? t("bookedCount", { groups: row.groups, covers: row.covers }) : "—"}
							</td>
							<td className="px-3 py-2.5 whitespace-nowrap">
								<WebText reason={row.webReason} />
							</td>
							{row.cells.map((cell, index) => (
								<td key={columns[index]!.id} className="px-3 py-2.5 whitespace-nowrap">
									<CellText cell={cell} />
								</td>
							))}
						</tr>
					))}
				</tbody>
			</table>
		</div>
	);
}

function WebText({ reason }: { reason: RejectReason | null }) {
	const t = useT(availabilityMessages);
	if (reason === null) {
		return (
			<span className="flex items-center gap-1.5 text-note font-semibold">
				<span aria-hidden className="size-2 rounded-full bg-ok" />
				{t("webOpen")}
			</span>
		);
	}
	return (
		<span className={cx("text-note", reason === "web_closed" ? "font-semibold text-warn" : "text-ink-3")}>
			{t(REASONS[reason] ?? "otherCell")}
		</span>
	);
}

function CellText({ cell }: { cell: Cell }) {
	const t = useT(availabilityMessages);
	return (
		<span className="flex flex-wrap items-baseline gap-x-2">
			{!cell.isAvailable ? (
				<span className="text-note text-ink-3">{t((cell.reason && REASONS[cell.reason]) ?? "otherCell")}</span>
			) : cell.remaining > 0 ? (
				<span className="font-semibold">{t("left", { n: cell.remaining })}</span>
			) : (
				<span className="text-note">{t("byMove")}</span>
			)}
			{cell.isWebStopped && <span className="text-sub font-semibold text-warn">{t("webStopped")}</span>}
		</span>
	);
}
