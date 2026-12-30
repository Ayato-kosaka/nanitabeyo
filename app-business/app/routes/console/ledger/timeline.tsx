import { Minus, Plus } from "lucide-react";
import { useCallback, useMemo, useState } from "react";
import {
	cardClass,
	ledgerMessages,
	LedgerTools,
	LEGEND,
	statusMessages,
	tableNames,
	Timeline,
	useGuestLabel,
	useIsPhone,
	useLedgerActions,
	useLedgerDate,
	useNewReservation,
	useSelectedReservation,
	type TimelineProps,
} from "../../../features/ledger";
import { buildAxis, ZOOMS, zoomsFor } from "../../../features/ledger/geometry";
import { cx } from "../../../lib/cx";
import { useLocale, useT } from "../../../lib/i18n";
import { useStore } from "../../../lib/store";
import { formatDate, formatTime } from "../../../lib/time";
import { useLedgerDay, useNow } from "../../../offline";
import { EmptyState, IconButton, LinkButton } from "../../../ui";

const ZOOM_KEY = "ledger-zoom";
const readZoom = (fallback: number) => {
	const saved = Number(localStorage.getItem(ZOOM_KEY));
	return (ZOOMS as readonly number[]).includes(saved) ? saved : fallback;
};

/** 台帳のタイムライン。縦が卓、横が時刻 */
export default function TimelineScreen() {
	const t = useT(ledgerMessages);
	const locale = useLocale();
	const statusText = useT(statusMessages);
	const { store, can } = useStore();
	const { date, today } = useLedgerDate();
	const { state } = useLedgerDay(date);
	const nowMs = useNow();
	const [selectedId, select] = useSelectedReservation();
	const { open } = useNewReservation();
	const { run } = useLedgerActions(date);
	const guestLabel = useGuestLabel();
	const isPhone = useIsPhone();
	const [zoom, setZoom] = useState(() => readZoom(36));
	const [space, setSpace] = useState(0);
	const zooms = useMemo(() => (state ? zoomsFor(space, buildAxis(state, 1)) : [...ZOOMS]), [space, state]);
	const level = Math.max(
		0,
		zooms.findLastIndex((one) => one <= zoom),
	);
	const zoomBy = (step: number) => {
		// 画面に収まる幅は端末ごとに違う。いちばん小さい倍率として覚え、開いた端末の幅で計算し直す
		const next = level + step === 0 ? ZOOMS[0] : zooms[level + step];
		if (!next) return;
		setZoom(next);
		localStorage.setItem(ZOOM_KEY, String(next));
	};
	const onMove = useCallback<NonNullable<TimelineProps["onMove"]>>(
		(command, reservation, to) => {
			if (!state) return;
			const name = guestLabel(reservation);
			const at =
				to && to.startMs !== reservation.startMs
					? ` ${formatTime(to.startMs, state.timeZone, state.settings.dayEndHour)}`
					: "";
			void run(command, {
				done: to ? t("moved", { name, to: `${tableNames(state, to.tableIds)}${at}` }) : t("unassignedDone", { name }),
				alternative: (failed) => {
					// 相手が 1 組だけなら、卓を入れ替えれば済むことが多い
					if (failed.type !== "seating.assign" || failed.startMs !== undefined || failed.tableIds.length !== 1)
						return null;
					const others = Object.entries(state.seats).filter(
						([id, seats]) =>
							id !== reservation.id &&
							seats.some(
								(seat) =>
									seat.tableId === failed.tableIds[0] &&
									seat.startMs < reservation.endMs &&
									reservation.startMs < seat.endMs,
							),
					);
					const other = others.length === 1 ? state.reservations[others[0]![0]] : undefined;
					if (!other || (state.seats[reservation.id] ?? []).length === 0) return null;
					const otherName = guestLabel(other);
					return {
						label: t("swap"),
						onPress: () =>
							void run(
								{ type: "seating.swap", reservationIds: [reservation.id, other.id] },
								{ done: t("swapped", { a: name, b: otherName }) },
							),
					};
				},
			});
		},
		[run, state, t, guestLabel],
	);
	const onCreate = useCallback<NonNullable<TimelineProps["onCreate"]>>((at) => open(at), [open]);

	if (!state) return null;
	if (Object.keys(state.tables).length === 0) {
		return (
			<EmptyState
				title={t("noTables")}
				body={t("noTablesBody")}
				action={can("floor:write") && <LinkButton to={`/app/${store.id}/settings/floor`}>{t("addTables")}</LinkButton>}
			/>
		);
	}
	const isEmpty = !Object.values(state.reservations).some(
		(row) => row.serviceDate === date && row.status !== "deleted",
	);
	return (
		<div className="flex h-full flex-col">
			<LedgerTools>
				{!isPhone && (
					<div className="flex max-[800px]:hidden">
						<IconButton label={t("zoomOut")} disabled={level === 0} onClick={() => zoomBy(-1)}>
							<Minus aria-hidden className="size-5" />
						</IconButton>
						<IconButton label={t("zoomIn")} disabled={level === zooms.length - 1} onClick={() => zoomBy(1)}>
							<Plus aria-hidden className="size-5" />
						</IconButton>
					</div>
				)}
			</LedgerTools>
			{isEmpty && (
				<p className="border-b border-line bg-surface px-4 py-3 text-ink-2">
					{t("emptyDay", { date: formatDate(date, locale) })}
				</p>
			)}
			<div className="min-h-0 flex-1">
				<Timeline
					state={state}
					nowMs={date === today ? nowMs : null}
					slotWidth={zooms[level]!}
					onSpace={setSpace}
					selectedId={selectedId}
					onOpen={select}
					onCreate={can("reservation:write") ? onCreate : undefined}
					onMove={can("seating:write") ? onMove : undefined}
				/>
			</div>
			<ul
				aria-label={t("legend")}
				className="no-print flex h-8 shrink-0 items-center gap-4 border-t border-line bg-surface px-4 text-sub text-ink-3 max-md:hidden">
				{LEGEND.map((status) => (
					<li key={status} className="flex items-center gap-1.5 whitespace-nowrap">
						<span aria-hidden className={cx("size-3 rounded-[3px] border-[1.5px]", cardClass[status])} />
						{status === "late" ? t("lateLegend") : statusText(status)}
					</li>
				))}
			</ul>
		</div>
	);
}
