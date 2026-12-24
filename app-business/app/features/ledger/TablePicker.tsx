import type { LedgerState, Reservation } from "@shared/domain/ledger/types";
import type { LedgerCommand } from "@shared/domain/ledger/commands";
import { activeTables, conflictsAt } from "@shared/domain/ledger/select";
import { useMemo, useState } from "react";
import { cx } from "../../lib/cx";
import { useT } from "../../lib/i18n";
import { useLedger, useReasonText } from "../../offline";
import { Button, ChipGroup, Dialog } from "../../ui";
import { ledgerMessages } from "./messages";
import { tableNames, tableSetFor } from "./tableSet";
import { useGuestLabel } from "./useGuestLabel";

/** 指で動かす代わりに、一覧から卓を選ぶ。キーボード・読み上げ・手袋の手でも同じことができる */
export function TablePicker({
	state,
	reservation,
	isOpen,
	onClose,
	onPick,
}: {
	state: LedgerState;
	reservation: Reservation;
	isOpen: boolean;
	onClose: () => void;
	onPick: (command: LedgerCommand, tableIds: readonly string[]) => void;
}) {
	const t = useT(ledgerMessages);
	const name = useGuestLabel()(reservation);
	return (
		<Dialog isOpen={isOpen} onClose={onClose} title={t("chooseTable", { name })}>
			{isOpen && <Choices state={state} reservation={reservation} onPick={onPick} />}
		</Dialog>
	);
}

type ChoicesProps = {
	state: LedgerState;
	reservation: Reservation;
	onPick: (command: LedgerCommand, tableIds: readonly string[]) => void;
};

/** 1 卓（足りなければ連結する組）から選ぶか、離れた卓に分けて座ってもらうか */
function Choices(props: ChoicesProps) {
	const t = useT(ledgerMessages);
	const { state, reservation } = props;
	const isSplit = (state.seats[reservation.id] ?? []).length > 1;
	const [mode, setMode] = useState<"one" | "many">("one");
	return (
		<div className="flex flex-col gap-3">
			{(reservation.partySize > 1 || isSplit) && Object.keys(state.tables).length > 1 && (
				<ChipGroup
					label={t("pickMode")}
					value={mode}
					onChange={setMode}
					options={[
						{ value: "one", label: t("pickOne") },
						{ value: "many", label: t("pickMany") },
					]}
				/>
			)}
			{mode === "one" ? <OneTable {...props} /> : <ManyTables {...props} />}
		</div>
	);
}

/** 使用中の卓に、あと何席残っているか。相席にできるのは、重なる組をすべて足しても座りきれるときだけ */
function seatsLeft(state: LedgerState, reservation: Reservation, tableId: string): number {
	const range = { startMs: reservation.startMs, endMs: reservation.endMs };
	const found = conflictsAt(state, [tableId], range, reservation.partySize, new Set([reservation.id]));
	if (found.blockIds.length > 0 || found.reservationIds.length === 0) return 0;
	const others = found.reservationIds.map((id) => state.reservations[id]!);
	// 卓をまたいで座っている組や貸切の組とは、同じ卓にできない
	if (others.some((row) => row.isPrivateHire || (state.seats[row.id] ?? []).length > 1)) return 0;
	return state.tables[tableId]!.maxParty - others.reduce((sum, row) => sum + row.partySize, 0);
}

function OneTable({ state, reservation, onPick }: ChoicesProps) {
	const t = useT(ledgerMessages);
	const reasonText = useReasonText();
	const ledger = useLedger();
	const current = useMemo(
		() => (state.seats[reservation.id] ?? []).map((seat) => seat.tableId),
		[state, reservation.id],
	);
	const choices = useMemo(() => {
		const range = { startMs: reservation.startMs, endMs: reservation.endMs };
		const seen = new Set<string>();
		return activeTables(state)
			.flatMap((table) => {
				const tableIds = tableSetFor(state, table.id, reservation.partySize, range, reservation.id);
				const key = [...tableIds].sort().join("|");
				if (seen.has(key)) return [];
				seen.add(key);
				const isCurrent = key === [...current].sort().join("|");
				const command: LedgerCommand = {
					type: "seating.assign",
					reservationId: reservation.id,
					tableIds,
					base: { lockNo: reservation.lockNo },
				};
				const result = ledger.preview(command, state.serviceDate);
				const left = result.ok || isCurrent || tableIds.length > 1 ? 0 : seatsLeft(state, reservation, table.id);
				return [
					{
						key,
						tableIds,
						command,
						isCurrent,
						isOpen: result.ok,
						reason: result.ok ? null : result.reason,
						sharing: left >= reservation.partySize ? ({ ...command, onConflict: "overlap" } as const) : null,
						left,
					},
				];
			})
			.sort((a, b) => Number(b.isOpen) - Number(a.isOpen) || Number(!!b.sharing) - Number(!!a.sharing));
	}, [state, reservation, current, ledger]);
	return (
		<ul className="-mx-2 divide-y divide-line">
			{choices.map((choice) => (
				<li key={choice.key} className="flex items-center gap-2">
					<button
						type="button"
						disabled={choice.isCurrent}
						onClick={() => onPick(choice.command, choice.tableIds)}
						className={cx(
							"flex min-h-14 min-w-0 flex-1 items-center gap-3 px-2 py-2 text-left hover-fine:bg-surface-2",
							choice.isCurrent && "bg-surface-2",
						)}>
						<span className={cx("w-24 shrink-0 font-bold", !choice.isOpen && "font-normal text-ink-3")}>
							{tableNames(state, choice.tableIds)}
						</span>
						<span className="min-w-0 flex-1 text-note text-ink-3">
							{choice.isCurrent
								? t("current")
								: choice.reason
									? reasonText(choice.reason, state, { omitsTables: true })
									: t("party", {
											n: choice.tableIds.reduce((sum, id) => sum + (state.tables[id]?.maxParty ?? 0), 0),
										})}
						</span>
					</button>
					{choice.sharing && (
						<Button
							aria-label={t("shareLabel", { table: tableNames(state, choice.tableIds), n: choice.left })}
							onClick={() => onPick(choice.sharing!, choice.tableIds)}>
							{t("share")}
						</Button>
					)}
				</li>
			))}
		</ul>
	);
}

/** 離れた卓に分けて座ってもらう。連結の設定が無い組み合わせは、店舗の判断として割り当てる */
function ManyTables({ state, reservation, onPick }: ChoicesProps) {
	const t = useT(ledgerMessages);
	const reasonText = useReasonText();
	const ledger = useLedger();
	const [picked, setPicked] = useState<readonly string[]>(() =>
		(state.seats[reservation.id] ?? []).map((seat) => seat.tableId),
	);
	const tables = useMemo(() => {
		const range = { startMs: reservation.startMs, endMs: reservation.endMs };
		const except = new Set([reservation.id]);
		return activeTables(state).map((table) => {
			const found = conflictsAt(state, [table.id], range, 1, except);
			return { table, isFree: found.reservationIds.length === 0 && found.blockIds.length === 0 };
		});
	}, [state, reservation]);
	const seats = picked.reduce((sum, id) => sum + (state.tables[id]?.maxParty ?? 0), 0);
	const command: LedgerCommand = {
		type: "seating.assign",
		reservationId: reservation.id,
		tableIds: picked,
		base: { lockNo: reservation.lockNo },
	};
	const result = picked.length > 0 ? ledger.preview(command, state.serviceDate) : null;
	const needsOverride = result && !result.ok && result.reason.code === "tables_not_joinable";
	const forced: LedgerCommand = needsOverride ? { ...command, override: t("overrideReason") } : command;
	const final = needsOverride ? ledger.preview(forced, state.serviceDate) : result;
	const isShort = seats < reservation.partySize;
	return (
		<div className="flex flex-col gap-3">
			<ul className="grid max-h-[50dvh] grid-cols-3 gap-2 overflow-y-auto">
				{tables
					.filter(({ table, isFree }) => isFree || picked.includes(table.id))
					.map(({ table }) => {
						const isOn = picked.includes(table.id);
						return (
							<li key={table.id}>
								<button
									type="button"
									aria-pressed={isOn}
									onClick={() => setPicked((ids) => (isOn ? ids.filter((id) => id !== table.id) : [...ids, table.id]))}
									className={cx(
										"flex min-h-14 w-full flex-col items-center justify-center rounded-m border px-1",
										isOn ? "border-ink bg-ink text-canvas" : "border-line-input hover-fine:bg-surface-2",
									)}>
									<span className="font-bold [overflow-wrap:anywhere]">{table.name}</span>
									<span className={cx("text-sub", !isOn && "text-ink-3")}>{t("seats", { n: table.maxParty })}</span>
								</button>
							</li>
						);
					})}
			</ul>
			<p aria-live="polite" className={cx("text-note", isShort ? "text-ink-3" : "text-ink-2")}>
				{t("splitTotal", { seats, n: reservation.partySize })}
				{!isShort && needsOverride && `。${t("splitNote")}`}
				{!isShort && final && !final.ok && `。${reasonText(final.reason, state)}`}
			</p>
			<Button
				variant="primary"
				disabledReason={isShort ? t("splitShort") : final && !final.ok ? reasonText(final.reason, state) : undefined}
				hideReason
				onClick={() => onPick(forced, picked)}>
				{t("splitSubmit", { table: tableNames(state, picked) || t("notDecided") })}
			</Button>
		</div>
	);
}
