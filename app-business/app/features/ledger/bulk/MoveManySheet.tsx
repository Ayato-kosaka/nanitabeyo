import { MAX_MOVE_MANY, type MoveManyInput, type MoveManyPlan, type PlannedMove } from "@shared/domain/ledger/bulk";
import { activeTables, minuteOf, reservationsOfDay, tableIdsOf } from "@shared/domain/ledger/select";
import type { LedgerState, Reservation } from "@shared/domain/ledger/types";
import { isOccupying } from "@shared/domain/reservationStatus";
import { ArrowRight } from "lucide-react";
import { memo, useCallback, useDeferredValue, useMemo, useState } from "react";
import { cx } from "../../../lib/cx";
import { useT } from "../../../lib/i18n";
import { formatMinute, formatTime } from "../../../lib/time";
import { useReasonText } from "../../../offline";
import { Button, Checkbox, ChipGroup, ChipMultiGroup, EmptyState, Field, Notice, Select, Sheet } from "../../../ui";
import { uiMessages } from "../../../ui/messages";
import { useComputed } from "../compute/useComputed";
import { ledgerMessages } from "../messages";
import { tableNames } from "../tableSet";
import { useGuestLabel } from "../useGuestLabel";
import { useLedgerActions } from "../useLedgerActions";
import { bulkMessages } from "./messages";

const SHIFTS = [15, 30, 45, 60, 90, 120, -15, -30, -60] as const;
type Mode = "time" | "table";
/** 開いた直後に描く行数。残りは続けて描く。何百件もある日でも、すぐに開く */
const FIRST_ROWS = 12;
const NO_PLAN: MoveManyPlan = { command: null, moves: [], problems: [] };

/** まとめて動かせる予約。着席中の組は、目の前で 1 組ずつ動かす */
export const movableOf = (state: LedgerState): Reservation[] =>
	reservationsOfDay(state)
		.filter((row) => isOccupying(row.status) && row.status !== "seated" && row.status !== "paid")
		.sort((a, b) => a.startMs - b.startMs);

/**
 * 開店が遅れた日に全部を 30 分ずらす、使えなくなった卓の予約をほかへ移す。
 * «だれが・どこから・どこへ» を全部見せてから、1 回で動かす。元に戻すのも 1 回。
 */
export function MoveManySheet({ state, nowMs, onClose }: { state: LedgerState; nowMs: number; onClose: () => void }) {
	const t = useT(bulkMessages);
	const shared = useT(ledgerMessages);
	const ui = useT(uiMessages);
	const { run } = useLedgerActions(state.serviceDate);
	const [mode, setMode] = useState<Mode>("time");
	const [shift, setShift] = useState<number>(30);
	const rows = useMemo(() => movableOf(state), [state]);
	const step = state.settings.slotMinutes;
	const starts = useMemo(
		() => [...new Set(rows.map((row) => Math.floor(minuteOf(state, row.startMs) / step) * step))],
		[rows, state, step],
	);
	const nowMinute = minuteOf(state, nowMs);
	const [fromMinute, setFromMinute] = useState<number | null>(null);
	const from = fromMinute ?? starts.find((minute) => minute + step > nowMinute) ?? starts[0] ?? 0;
	const [avoided, setAvoided] = useState<readonly string[]>([]);
	const [dropped, setDropped] = useState<ReadonlySet<string>>(new Set());
	const [isBusy, setIsBusy] = useState(false);

	const candidates = useMemo(
		() =>
			mode === "time"
				? rows.filter((row) => minuteOf(state, row.startMs) >= from)
				: rows.filter((row) => tableIdsOf(state, row.id).some((id) => avoided.includes(id))),
		[mode, rows, state, from, avoided],
	);
	const minute = Math.floor(nowMs / 60_000) * 60_000;
	const args = useMemo(
		(): [MoveManyInput, number] => [
			{
				ids: candidates.filter((row) => !dropped.has(row.id)).map((row) => row.id),
				...(mode === "time" ? { shiftMinutes: shift } : { avoidTableIds: avoided }),
			},
			minute,
		],
		[candidates, dropped, mode, shift, avoided, minute],
	);
	const { answer, isPending } = useComputed("moveMany", state, args);
	const plan = answer?.result ?? NO_PLAN;
	const listed = useDeferredValue(candidates, candidates.slice(0, FIRST_ROWS));
	const moves = new Map(plan.moves.map((move) => [move.id, move]));
	const problems = new Map(plan.problems.map((problem) => [problem.id, problem]));
	const extras = plan.moves.filter((move) => move.isExtra);
	const hard = plan.problems.filter((problem) => !problem.canOverride);
	const soft = plan.problems.filter((problem) => problem.canOverride);
	const count = plan.moves.length;
	const isTooMany = count > MAX_MOVE_MANY;
	const drop = useCallback(
		(ids: readonly string[], isOff: boolean) =>
			setDropped((current) => {
				const next = new Set(current);
				for (const id of ids)
					if (isOff) next.add(id);
					else next.delete(id);
				return next;
			}),
		[],
	);
	const save = async () => {
		if (!plan.command) return;
		setIsBusy(true);
		const command = soft.length > 0 ? { ...plan.command, override: shared("overrideReason") } : plan.command;
		const isDone = await run(command, { done: t("done", { n: count }) });
		setIsBusy(false);
		if (isDone) onClose();
	};
	const isAllOff = candidates.every((row) => dropped.has(row.id));
	return (
		<Sheet
			isOpen
			onClose={onClose}
			title={t("title")}
			footer={
				<>
					<Button size="l" onClick={onClose}>
						{ui("back")}
					</Button>
					{count > 0 && (
						<Button
							size="l"
							variant="primary"
							className="flex-1"
							// 表示中の案は 1 つ前の条件のもの。いまの条件の案が出るまで適用させない
							isBusy={isBusy || isPending}
							disabledReason={
								hard.length > 0
									? t("problems", { n: hard.length })
									: isTooMany
										? t("tooMany", { n: MAX_MOVE_MANY })
										: undefined
							}
							hideReason={hard.length > 0}
							onClick={() => void save()}>
							{t("submit", { n: count })}
						</Button>
					)}
				</>
			}>
			<div className="flex flex-col gap-5">
				<ChipGroup
					label={t("mode")}
					value={mode}
					onChange={(next) => {
						setMode(next);
						setDropped(new Set());
					}}
					options={[
						{ value: "time", label: t("modeTime") },
						{ value: "table", label: t("modeTable") },
					]}
				/>
				{mode === "time" ? (
					<div className="grid grid-cols-2 gap-3">
						<Field label={t("from")}>
							<Select
								value={String(from)}
								options={starts.map((value) => ({
									value: String(value),
									label: t("fromOption", { time: formatMinute(value) }),
								}))}
								onChange={(value) => setFromMinute(Number(value))}
							/>
						</Field>
						<Field label={t("shift")}>
							<Select
								value={String(shift)}
								options={SHIFTS.map((value) => ({
									value: String(value),
									label: t(value > 0 ? "later" : "earlier", { n: Math.abs(value) }),
								}))}
								onChange={(value) => setShift(Number(value))}
							/>
						</Field>
					</div>
				) : (
					<div className="flex flex-col gap-1.5">
						<p className="font-semibold">{t("tables")}</p>
						<p className="text-note text-ink-3">{t("tablesHint")}</p>
						<ChipMultiGroup
							label={t("tables")}
							className="max-h-52 overflow-y-auto py-1"
							value={avoided}
							onChange={setAvoided}
							options={activeTables(state).map((table) => ({ value: table.id, label: table.name }))}
						/>
					</div>
				)}
				{hard.length > 0 && (
					<Notice
						tone="danger"
						action={
							<Button
								onClick={() =>
									drop(
										hard.map((problem) => problem.id),
										true,
									)
								}>
								{t("dropProblems")}
							</Button>
						}>
						{t("problems", { n: hard.length })}
					</Notice>
				)}
				{hard.length === 0 && soft.length > 0 && <Notice tone="warn">{t("warns", { n: soft.length })}</Notice>}
				{candidates.length === 0 ? (
					mode === "table" && avoided.length === 0 ? (
						<p className="text-ink-3">{t("pickTables")}</p>
					) : (
						<EmptyState title={t("noTargets")} body={t("noTargetsBody")} />
					)
				) : (
					<section className="flex flex-col gap-1">
						<div className="flex items-center justify-between gap-3">
							<h3 className="font-semibold">{t("targets", { n: candidates.length })}</h3>
							<Button
								variant="quiet"
								onClick={() =>
									drop(
										candidates.map((row) => row.id),
										!isAllOff,
									)
								}>
								{t(isAllOff ? "selectAll" : "selectNone")}
							</Button>
						</div>
						<ul className="divide-y divide-line border-y border-line">
							{listed.map((row) => (
								<li key={row.id}>
									<MoveRow
										state={state}
										row={row}
										move={moves.get(row.id) ?? null}
										problem={problems.get(row.id) ?? null}
										isOn={!dropped.has(row.id)}
										onDrop={drop}
									/>
								</li>
							))}
						</ul>
					</section>
				)}
				{extras.length > 0 && (
					<section className="flex flex-col gap-1">
						<h3 className="font-semibold">{t("extras")}</h3>
						<ul className="divide-y divide-line border-y border-line">
							{extras.map((move) => (
								<li key={move.id} className="py-2">
									<Who row={state.reservations[move.id]!} />
									<Change state={state} move={move} />
								</li>
							))}
						</ul>
					</section>
				)}
				{mode === "time" && count > 0 && <p className="text-note text-ink-3">{t("notify")}</p>}
			</div>
		</Sheet>
	);
}

function Who({ row }: { row: Reservation }) {
	const shared = useT(ledgerMessages);
	const guestLabel = useGuestLabel();
	return (
		<span className="font-semibold [overflow-wrap:anywhere]">
			{guestLabel(row)} {shared("party", { n: row.partySize })}
		</span>
	);
}

const MoveRow = memo(function MoveRow({
	state,
	row,
	move,
	problem,
	isOn,
	onDrop,
}: {
	state: LedgerState;
	row: Reservation;
	move: PlannedMove | null;
	problem: { code: string; canOverride: boolean } | null;
	isOn: boolean;
	onDrop: (ids: readonly string[], isOff: boolean) => void;
}) {
	const t = useT(bulkMessages);
	const shared = useT(ledgerMessages);
	const reasonText = useReasonText();
	const time = formatTime(row.startMs, state.timeZone, state.settings.dayEndHour);
	return (
		<Checkbox
			checked={isOn}
			onChange={(next) => onDrop([row.id], !next)}
			label={<Who row={row} />}
			description={
				!isOn || (!move && !problem) ? (
					`${time} ${tableNames(state, tableIdsOf(state, row.id)) || shared("unassigned")}`
				) : (
					<>
						{move && <Change state={state} move={move} />}
						{problem && (
							<span className={cx("block font-semibold", problem.canOverride ? "text-warn" : "text-danger")}>
								{!problem.canOverride && `${t("problem")}（`}
								{reasonText({ code: problem.code, details: { partySize: row.partySize } }, state)}
								{!problem.canOverride && "）"}
							</span>
						)}
					</>
				)
			}
		/>
	);
});

/** 変わる所だけを «前 → 後» で並べる */
function Change({ state, move }: { state: LedgerState; move: PlannedMove }) {
	const t = useT(bulkMessages);
	const shared = useT(ledgerMessages);
	const time = (ms: number) => formatTime(ms, state.timeZone, state.settings.dayEndHour);
	const names = (ids: readonly string[]) => tableNames(state, ids) || shared("unassigned");
	const [before, after] = [names(move.from.tableIds), names(move.to.tableIds)];
	const arrow = <ArrowRight aria-label="→" className="inline size-3.5 align-[-2px]" />;
	return (
		<span className="block text-note text-ink-2">
			{time(move.from.startMs)}
			{move.from.startMs !== move.to.startMs && (
				<>
					{" "}
					{arrow} <strong className="text-ink">{time(move.to.startMs)}</strong>
				</>
			)}
			<span className="ml-3">
				{before === after ? (
					t("sameTable", { table: before })
				) : (
					<>
						{before} {arrow} <strong className="text-ink">{after}</strong>
					</>
				)}
			</span>
		</span>
	);
}
