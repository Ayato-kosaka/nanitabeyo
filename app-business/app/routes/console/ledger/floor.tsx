import { minuteOf, coversAt } from "@shared/domain/ledger/select";
import type { LedgerState } from "@shared/domain/ledger/types";
import { toInstant } from "@shared/domain/serviceDate";
import { useMemo, useState } from "react";
import {
	FloorMap,
	floorAt,
	floorMessages,
	ledgerMessages,
	StatusTag,
	statusMessages,
	useGuestLabel,
	useLedgerDate,
	useNewReservation,
	useSelectedReservation,
	visualStatusOf,
	type FloorTable,
} from "../../../features/ledger";
import { useT } from "../../../lib/i18n";
import { useStore } from "../../../lib/store";
import { formatMinute } from "../../../lib/time";
import { useLedgerDay, useNow } from "../../../offline";
import { Button, ChipGroup, Dialog, EmptyState, LinkButton, List, ListRow } from "../../../ui";

const HOUR = 60 * 60_000;

/** 台帳のフロア。いまの店の中を配置図で見る。つまみで先の時刻も見られる */
export default function FloorScreen() {
	const t = useT(floorMessages);
	const ledger = useT(ledgerMessages);
	const { store, can } = useStore();
	const { date, today } = useLedgerDate();
	const { state } = useLedgerDay(date);
	const nowMs = useNow();
	const [selectedId, select] = useSelectedReservation();
	const { open } = useNewReservation();
	const guestLabel = useGuestLabel();
	const [areaId, setAreaId] = useState<string | null>(null);
	/** null は «いま»（今日）か、その日のいちばん混む時刻（ほかの日） */
	const [picked, setPicked] = useState<{ date: string; minute: number } | null>(null);
	const [opened, setOpened] = useState<string | null>(null);

	const isToday = date === today;
	const range = useMemo(() => (state ? hoursOf(state) : null), [state]);
	const busiest = useMemo(() => (state && !isToday ? busiestMinute(state) : null), [state, isToday]);
	const pickedMinute = picked?.date === date ? picked.minute : null;
	const minute = state ? (pickedMinute ?? (isToday ? minuteOf(state, nowMs) : busiest!)) : 0;
	const isLive = isToday && pickedMinute === null;
	const atMs = !state ? nowMs : isLive ? nowMs : toInstant(date, minute, state.timeZone).getTime();
	const floor = useMemo(() => (state ? floorAt(state, atMs) : []), [state, atMs]);

	if (!state || !range) return null;
	if (floor.length === 0) {
		return (
			<EmptyState
				title={ledger("noTables")}
				body={ledger("noTablesBody")}
				action={
					can("floor:write") && <LinkButton to={`/app/${store.id}/settings/floor`}>{ledger("addTables")}</LinkButton>
				}
			/>
		);
	}
	const areas = state.areas.filter((area) => floor.some((item) => item.table.areaId === area.id));
	const area = areas.find((item) => item.id === areaId) ?? areas[0];
	const shown = area ? floor.filter((item) => item.table.areaId === area.id) : floor;
	const loose = Object.values(state.reservations)
		.filter((row) => row.isUnassigned && row.startMs < atMs + 2 * HOUR && row.endMs > atMs)
		.filter((row) => ["hold", "requested", "confirmed", "seated"].includes(row.status))
		.sort((a, b) => a.startMs - b.startMs);
	const used = floor.filter((item) => item.now.length > 0).length;
	const press = (item: FloorTable) => {
		if (item.now.length === 1 && !item.table.isShared) select(item.now[0]!.reservation.id);
		else setOpened(item.table.id);
	};
	const openedTable = floor.find((item) => item.table.id === opened);
	const bookMinute = Math.ceil(minute / state.settings.slotMinutes) * state.settings.slotMinutes;
	return (
		<div className="flex h-full flex-col">
			{(areas.length > 1 || loose.length > 0) && (
				<div className="flex shrink-0 items-center gap-2 overflow-x-auto border-b border-line bg-surface px-3 py-1.5">
					{areas.length > 1 && (
						<ChipGroup
							label={t("areas")}
							value={area?.id ?? null}
							onChange={setAreaId}
							options={areas.map((item) => {
								const own = floor.filter((row) => row.table.areaId === item.id);
								const count = own.filter((row) => row.now.length > 0).length;
								return { value: item.id, label: `${item.name} ${count}/${own.length}` };
							})}
							className="shrink-0 flex-nowrap"
						/>
					)}
					{loose.length > 0 && (
						<>
							<span className="ml-3 shrink-0 text-note font-bold">{ledger("unassigned")}</span>
							{loose.map((row) => (
								<Button key={row.id} className="shrink-0" onClick={() => select(row.id)}>
									{formatMinute(minuteOf(state, row.startMs))} {guestLabel(row)} {ledger("party", { n: row.partySize })}
								</Button>
							))}
						</>
					)}
				</div>
			)}
			<FloorMap
				key={area?.id}
				state={state}
				tables={shown}
				areaName={area?.name ?? ""}
				atMs={atMs}
				isLive={isLive}
				nowMs={nowMs}
				selectedId={selectedId}
				onPress={press}
			/>
			<div className="flex shrink-0 items-center gap-3 border-t border-line bg-surface px-4 py-2">
				{/* 幅を変えない。つまみを動かしている最中に «いまに戻す» が出て、つまみがずれるのを防ぐ */}
				<div className="flex w-44 shrink-0 items-center gap-2 max-md:w-36">
					<p className="text-title font-bold tabular-nums">{formatMinute(minute)}</p>
					{isLive ? (
						<span className="text-note text-ink-3">{t("now")}</span>
					) : (
						isToday && (
							<Button
								variant="quiet"
								className="px-2 text-link! hover-fine:underline hover-fine:underline-offset-4"
								onClick={() => setPicked(null)}>
								{t("backToNow")}
							</Button>
						)
					)}
				</div>
				<input
					type="range"
					aria-label={t("at")}
					aria-valuetext={formatMinute(minute)}
					min={range.from}
					max={range.to}
					step={state.settings.slotMinutes}
					value={Math.min(range.to, Math.max(range.from, minute))}
					onChange={(event) => setPicked({ date, minute: Number(event.target.value) })}
					className="h-tap min-w-0 flex-1 accent-pick"
				/>
				{/* 件数は表示時刻の時点のもの。桁が変わっても、つまみの位置がずれない幅を取る */}
				<p className="flex w-44 shrink-0 justify-end gap-3 text-note whitespace-nowrap text-ink-3 tabular-nums max-md:hidden">
					<span>{t("usedCount", { n: used })}</span>
					<span className="font-semibold text-ink">
						{t("freeCount", {
							n: floor.filter((item) => item.now.length === 0 && item.blockedUntilMs === null).length,
						})}
					</span>
				</p>
			</div>
			<Dialog
				isOpen={openedTable !== undefined}
				onClose={() => setOpened(null)}
				title={openedTable ? t("tableDay", { table: openedTable.table.name }) : ""}
				footer={
					openedTable &&
					can("reservation:write") && (
						<Button
							variant="primary"
							onClick={() => {
								setOpened(null);
								open({ tableId: openedTable.table.id, minute: bookMinute });
							}}>
							{t("book")}
						</Button>
					)
				}>
				{openedTable && (
					<TableDay
						state={state}
						item={openedTable}
						nowMs={nowMs}
						onOpen={(id) => {
							setOpened(null);
							select(id);
						}}
					/>
				)}
			</Dialog>
		</div>
	);
}

function TableDay({
	state,
	item,
	nowMs,
	onOpen,
}: {
	state: LedgerState;
	item: FloorTable;
	nowMs: number;
	onOpen: (id: string) => void;
}) {
	const t = useT(floorMessages);
	const statusText = useT(statusMessages);
	const ledger = useT(ledgerMessages);
	const guestLabel = useGuestLabel();
	const rows = Object.values(state.reservations)
		.filter((row) => (state.seats[row.id] ?? []).some((seat) => seat.tableId === item.table.id))
		.filter((row) => !["cancelled", "no_show", "deleted"].includes(row.status))
		.sort((a, b) => a.startMs - b.startMs);
	return (
		<div className="flex flex-col gap-3">
			<p className="text-note text-ink-3">{t("max", { min: item.table.minParty, max: item.table.maxParty })}</p>
			{rows.length === 0 ? (
				<p className="py-2 text-ink-2">{t("tableDayEmpty")}</p>
			) : (
				<List className="-mx-2">
					{rows.map((row) => {
						const { status, lateMinutes } = visualStatusOf(row, nowMs, state.settings);
						return (
							<ListRow
								key={row.id}
								title={`${formatMinute(minuteOf(state, row.startMs))} ${guestLabel(row)}`}
								description={ledger("party", { n: row.partySize })}
								trailing={<StatusTag status={status} text={statusText(status, { n: lateMinutes })} />}
								onClick={() => onOpen(row.id)}
							/>
						);
					})}
				</List>
			)}
		</div>
	);
}

/** つまみの範囲。その日の営業の始まりから終わりまで */
function hoursOf(state: LedgerState): { from: number; to: number } {
	const weekday = new Date(`${state.serviceDate}T00:00:00Z`).getUTCDay();
	const own = state.periods.filter((period) => period.daysOfWeek.includes(weekday));
	if (own.length === 0) return { from: 10 * 60, to: 24 * 60 };
	return {
		from: Math.min(...own.map((period) => period.startMinute)),
		to: Math.max(...own.map((period) => period.endMinute)),
	};
}

/** その日いちばん人が多い時刻。ほかの日を開いたとき、空っぽの開店直後を見せない */
function busiestMinute(state: LedgerState): number {
	const { from, to } = hoursOf(state);
	const covers = coversAt(state).map((row) => ({
		from: minuteOf(state, row.startMs),
		to: minuteOf(state, row.endMs),
		partySize: row.partySize,
	}));
	let best = { minute: Math.min(to, 19 * 60), covers: 0 };
	for (let minute = from; minute <= to; minute += 30) {
		const total = covers.reduce((sum, row) => sum + (row.from <= minute && minute < row.to ? row.partySize : 0), 0);
		if (total > best.covers) best = { minute, covers: total };
	}
	return best.minute;
}
