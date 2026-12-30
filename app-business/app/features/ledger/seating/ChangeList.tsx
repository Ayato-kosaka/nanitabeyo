import type { LedgerState } from "@shared/domain/ledger/types";
import { useEffect, useRef } from "react";
import { useNavigate } from "react-router";
import { cx } from "../../../lib/cx";
import { useT } from "../../../lib/i18n";
import { useStore } from "../../../lib/store";
import { formatTime } from "../../../lib/time";
import { useReasonText, type RefusalReason } from "../../../offline";
import { Button, LinkButton, List, showToast } from "../../../ui";
import { ledgerMessages } from "../messages";
import { tableNames } from "../tableSet";
import { useGuestLabel } from "../useGuestLabel";
import { useLedgerActions } from "../useLedgerActions";
import { blockerOf, labelOf, revertOf, whyOf, type Change } from "./changes";
import { kindMessages, seatingMessages } from "./messages";
import { KIND_TONE } from "./SplitDiff";

/** 変わった予約だけを時刻の順に。1 行で «だれが・どこからどこへ・なぜ» が分かり、その 1 件だけ戻せる */
export function ChangeList({
	state,
	changes,
	selectedId,
	onSelect,
}: {
	state: LedgerState;
	changes: readonly Change[];
	selectedId: string | null;
	onSelect: (reservationId: string | null) => void;
}) {
	const t = useT(seatingMessages);
	return (
		<List label={t("changes")} testId="seating-changes" className="@container">
			{changes.map((change) => (
				<ChangeRow
					key={change.reservationId}
					state={state}
					change={change}
					isSelected={change.reservationId === selectedId}
					onSelect={() => onSelect(change.reservationId === selectedId ? null : change.reservationId)}
				/>
			))}
		</List>
	);
}

function ChangeRow({
	state,
	change,
	isSelected,
	onSelect,
}: {
	state: LedgerState;
	change: Change;
	isSelected: boolean;
	onSelect: () => void;
}) {
	const t = useT(seatingMessages);
	const kindText = useT(kindMessages);
	const { store, can } = useStore();
	const { run } = useLedgerActions(state.serviceDate);
	const guestLabel = useGuestLabel();
	const reasonText = useReasonText();
	const navigate = useNavigate();
	const { kind, row } = change;
	const label = labelOf(kind, row);
	const name = row ? guestLabel(row) : t("movedAway");
	const isAllowed = kind === "removed" ? can("reservation:cancel") : can("seating:write") && can("reservation:write");
	const commands = isAllowed ? revertOf(change) : [];
	const ref = useRef<HTMLLIElement>(null);
	useEffect(() => {
		if (isSelected) ref.current?.scrollIntoView({ block: "nearest" });
	}, [isSelected]);
	/** 前の卓にほかの予約が入っていて戻せないとき、その予約を開いて変更できるようにする */
	const explainTaken = (reason: RefusalReason): boolean => {
		const blocker = blockerOf(reason);
		if (!blocker) return false;
		showToast({
			message: t("revertTaken", { reason: reasonText(reason, state) }),
			tone: "failed",
			action: {
				label: t("revertOpen"),
				onPress: () => void navigate(`/app/${store.id}/reservations/${blocker}?date=${state.serviceDate}`),
			},
		});
		return true;
	};
	const revert = async () => {
		for (const [index, command] of commands.entries()) {
			const isLast = index === commands.length - 1;
			const done = isLast ? t("revertDone", { name }) : undefined;
			if (!(await run(command, { done, onRefused: explainTaken }))) return;
		}
	};
	return (
		<li
			ref={ref}
			className={cx("flex flex-wrap items-center gap-x-3 gap-y-1 py-1.5 pr-1", isSelected && "bg-surface-3")}>
			<button
				type="button"
				aria-pressed={isSelected}
				onClick={onSelect}
				className="grid min-h-tap min-w-0 flex-1 @max-[560px]:basis-full grid-cols-[52px_minmax(0,1fr)] items-center gap-x-3 gap-y-0.5 rounded-s px-2 py-1.5 text-left @min-[760px]:grid-cols-[52px_minmax(0,1.1fr)_minmax(0,1.3fr)_84px_minmax(0,1fr)]">
				<span className="font-bold">
					{formatTime((change.to ?? change.from!).startMs, state.timeZone, state.settings.dayEndHour)}
				</span>
				<span className="truncate font-semibold">{name}</span>
				<span className="font-semibold @max-[760px]:col-start-2">
					<Difference state={state} change={change} />
				</span>
				<span className="flex items-center gap-2 @max-[760px]:col-start-2">
					<span
						className={cx(
							"rounded-s border px-1.5 py-0.5 text-sub font-bold whitespace-nowrap",
							KIND_TONE[label].badge,
						)}>
						{kindText(label)}
					</span>
					<span className="text-note text-ink-3 @min-[760px]:hidden">{t(whyOf(change))}</span>
				</span>
				<span className="truncate text-note text-ink-3 @max-[760px]:hidden">{t(whyOf(change))}</span>
			</button>
			{/* 元に戻せない行でも幅を変えない。行ごとに変わると、左の列の位置がそろわない */}
			<span className="flex justify-end gap-2 @max-[560px]:ml-auto @max-[560px]:pb-1 @min-[560px]:w-44">
				{commands.length > 0 ? (
					<Button aria-label={t("revertLabel", { name })} onClick={() => void revert()}>
						{t("revert")}
					</Button>
				) : (
					<Gap>{t("revert")}</Gap>
				)}
				{row ? (
					<LinkButton
						variant="quiet"
						aria-label={t("openLabel", { name })}
						to={`/app/${store.id}/reservations/${row.id}?date=${state.serviceDate}`}>
						{t("open")}
					</LinkButton>
				) : (
					<Gap>{t("open")}</Gap>
				)}
			</span>
		</li>
	);
}

/** 操作の無い行でもボタンと同じ幅を空け、上下の行と列の位置をそろえる。1 列に並べる狭い幅では空けない */
const Gap = ({ children }: { children: string }) => (
	<span aria-hidden className="invisible border border-transparent px-4 text-body font-semibold @max-[560px]:hidden">
		{children}
	</span>
);

/** «T5 → T6» «19:00 → 19:30» «2名 → 3名»。変わった項目だけ */
function Difference({ state, change: { from, to } }: { state: LedgerState; change: Change }) {
	const shared = useT(ledgerMessages);
	const seat = (tableIds: readonly string[]) => tableNames(state, tableIds) || shared("unassigned");
	const time = (ms: number) => formatTime(ms, state.timeZone, state.settings.dayEndHour);
	const party = (n: number) => shared("party", { n });
	if (!from || !to) {
		const only = (to ?? from)!;
		return (
			<span className={cx(!to && "text-ink-3 line-through")}>
				{seat(only.tableIds)} {party(only.partySize)}
			</span>
		);
	}
	const parts = [
		from.tableIds.join("|") !== to.tableIds.join("|") && [seat(from.tableIds), seat(to.tableIds)],
		from.startMs !== to.startMs && [time(from.startMs), time(to.startMs)],
		from.partySize !== to.partySize && [party(from.partySize), party(to.partySize)],
	].filter((part) => part !== false);
	return (
		<span className="flex flex-wrap gap-x-4">
			{parts.map(([before, after]) => (
				<span key={before}>
					<span className="text-ink-3">{before}</span> → {after}
				</span>
			))}
		</span>
	);
}
