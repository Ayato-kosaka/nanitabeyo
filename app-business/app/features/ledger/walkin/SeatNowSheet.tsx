import { slotsOf } from "@shared/domain/ledger/select";
import type { LedgerState, WaitlistEntry } from "@shared/domain/ledger/types";
import { useDeferredValue, useMemo, useState } from "react";
import { cx } from "../../../lib/cx";
import { useT } from "../../../lib/i18n";
import { formatTime } from "../../../lib/time";
import { useLedger, useReasonText } from "../../../offline";
import { Button, Field, Input, Notice, Select, Sheet, SkeletonRows } from "../../../ui";
import { uiMessages } from "../../../ui/messages";
import { PartyPicker } from "../booking/PartyPicker";
import { floorAt, minutesUntil } from "../floor";
import { ledgerMessages } from "../messages";
import { tableNames } from "../tableSet";
import { useLedgerActions } from "../useLedgerActions";
import { seatNowMessages } from "./messages";
import { seatNowChoices, seatNowCommand, usualStayMinutes, type SeatNowChoice } from "./seatNow";

const STAYS = [30, 45, 60, 75, 90, 105, 120, 150, 180] as const;
const SHOWN = 6;
/** これより先の予約は、残りの分数を添えても判断の材料にならない */
const FAR_MINUTES = 180;

/**
 * 予約なしの来店と、順番待ちのお客様を卓へ通す。人数を選べば、人数に合う空いた卓が 1 つ選ばれているので、
 * そのまま 1 回で終わる。
 */
export function SeatNowSheet({
	state,
	nowMs,
	entry = null,
	onClose,
	onQueue,
}: {
	state: LedgerState;
	nowMs: number;
	/** 順番待ちから通すとき */
	entry?: WaitlistEntry | null;
	onClose: () => void;
	/** 空いた卓が無いとき、順番待ちの登録へ移る */
	onQueue?: (partySize: number) => void;
}) {
	const t = useT(seatNowMessages);
	const shared = useT(ledgerMessages);
	const ui = useT(uiMessages);
	const ledger = useLedger();
	const reasonText = useReasonText();
	const { run } = useLedgerActions(state.serviceDate);
	const [id] = useState(() => crypto.randomUUID());
	const [partySize, setPartySize] = useState(entry?.partySize ?? 2);
	const [stay, setStay] = useState<number | null>(null);
	const [name, setName] = useState(entry?.guestName ?? "");
	const [pickedKey, setPickedKey] = useState<string | null>(null);
	const [isAll, setIsAll] = useState(false);
	const [isBusy, setIsBusy] = useState(false);
	// 分が変わったときだけ組み直す。毎秒の時計で並び順が変わると、選択の途中で行が動く
	const minute = Math.floor(nowMs / 60_000) * 60_000;
	const usual = useMemo(() => usualStayMinutes(state, partySize, minute), [state, partySize, minute]);
	// 開いた瞬間は人数の選択だけを出し、続けて卓を計算する。卓の多い店舗でも、すぐに開く
	const isOpened = useDeferredValue(true, false);
	const choices = useMemo(
		() => (isOpened ? seatNowChoices(state, { partySize, stayMinutes: stay ?? usual, nowMs: minute }) : []),
		[isOpened, state, partySize, stay, usual, minute],
	);
	const time = (ms: number) => formatTime(ms, state.timeZone, state.settings.dayEndHour);
	const best = choices.find((choice) => choice.kind !== "shared") ?? null;
	const picked = choices.find((choice) => choice.key === pickedKey) ?? best;
	const command = picked && seatNowCommand({ id, partySize, stayMinutes: stay, choice: picked, name, entry });
	const preview = command && ledger.preview(command, state.serviceDate);
	const free = choices.filter((choice) => choice.kind !== "shared" && choice.tableIds.length === 1).length;
	const shown = isAll ? choices : withPicked(choices, picked);
	const save = async () => {
		if (!command) return;
		setIsBusy(true);
		const isDone = await run(command, { done: t("done", { table: tableNames(state, command.tableIds!) }) });
		setIsBusy(false);
		if (isDone) onClose();
	};
	const who =
		entry &&
		[
			entry.ticketNo !== null && t("ticket", { no: String(entry.ticketNo) }),
			shared("nameSuffix", { name: entry.guestName }),
		]
			.filter(Boolean)
			.join(" ");
	const warnings = preview?.ok ? preview.warnings.filter((warning) => warning.code !== "table_occupied") : [];
	return (
		<Sheet
			isOpen
			onClose={onClose}
			title={who ? t("titleQueue", { who }) : t("title")}
			footer={
				<>
					<Button size="l" onClick={onClose}>
						{ui("back")}
					</Button>
					{picked && (
						<Button
							size="l"
							variant="primary"
							className="flex-1"
							isBusy={isBusy}
							disabledReason={preview && !preview.ok ? reasonText(preview.reason, state) : undefined}
							onClick={() => void save()}>
							{t("submit", { table: tableNames(state, picked.tableIds) })}
						</Button>
					)}
				</>
			}>
			<div className="flex flex-col gap-5">
				<Field label={t("party")}>
					<PartyPicker
						value={partySize}
						onChange={(value) => {
							setPartySize(value);
							setPickedKey(null);
						}}
					/>
				</Field>
				{!isOpened ? (
					<SkeletonRows count={4} />
				) : picked ? (
					<fieldset className="flex flex-col gap-2">
						<legend className="flex w-full flex-wrap items-baseline justify-between gap-x-3 pb-1.5">
							<span className="text-note font-semibold">{t("tables")}</span>
							<span className="text-note text-ink-3">{t("freeCount", { n: free })}</span>
						</legend>
						<ul className="divide-y divide-line rounded-m border border-line-input">
							{shown.map((choice) => (
								<li key={choice.key}>
									<label
										className={cx(
											"flex min-h-14 cursor-pointer items-center gap-3 px-3 py-2 first:rounded-t-m",
											choice.key === picked.key ? "bg-surface-2" : "hover-fine:bg-surface-2",
										)}>
										<input
											type="radio"
											name="seat-now-table"
											checked={choice.key === picked.key}
											onChange={() => setPickedKey(choice.key)}
											className="size-5 shrink-0 accent-ink"
										/>
										<span className="w-20 shrink-0 font-bold [overflow-wrap:anywhere]">
											{tableNames(state, choice.tableIds)}
										</span>
										<ChoiceNote state={state} choice={choice} nowMs={minute} time={time} />
									</label>
								</li>
							))}
						</ul>
						{shown.length < choices.length && (
							<Button variant="quiet" className="self-start" onClick={() => setIsAll(true)}>
								{t("showAll", { n: choices.length - shown.length })}
							</Button>
						)}
					</fieldset>
				) : (
					<NoTable state={state} partySize={partySize} nowMs={minute} time={time}>
						{!entry && onQueue && (
							<Button variant="primary" onClick={() => onQueue(partySize)}>
								{t("toQueue")}
							</Button>
						)}
					</NoTable>
				)}
				{warnings.length > 0 && (
					<Notice tone="warn">{warnings.map((warning) => reasonText(warning, state)).join("。")}</Notice>
				)}
				{picked && (
					<>
						<Field label={t("stay")}>
							<Select
								value={stay === null ? "usual" : String(stay)}
								options={[
									{ value: "usual", label: t("stayUsual", { n: usual }) },
									...STAYS.map((minutes) => ({ value: String(minutes), label: t("minutes", { n: minutes }) })),
								]}
								onChange={(value) => setStay(value === "usual" ? null : Number(value))}
							/>
						</Field>
						<Field label={t("name")} hint={t("nameHint")}>
							<Input value={name} maxLength={80} onChange={(event) => setName(event.target.value)} />
						</Field>
					</>
				)}
			</div>
		</Sheet>
	);
}

/** 選んだ卓が «ほかの卓» の中に隠れないようにする */
function withPicked(choices: readonly SeatNowChoice[], picked: SeatNowChoice | null): readonly SeatNowChoice[] {
	const shown = choices.slice(0, SHOWN);
	return !picked || shown.includes(picked) ? shown : [...shown.slice(0, SHOWN - 1), picked];
}

function ChoiceNote({
	state,
	choice,
	nowMs,
	time,
}: {
	state: LedgerState;
	choice: SeatNowChoice;
	nowMs: number;
	time: (ms: number) => string;
}) {
	const t = useT(seatNowMessages);
	const seated =
		choice.kind === "shared"
			? (floorAt(state, nowMs)
					.find((item) => item.table.id === choice.tableIds[0])
					?.now.reduce((sum, seat) => sum + seat.reservation.partySize, 0) ?? 0)
			: 0;
	return (
		<span className="min-w-0 flex-1 text-note">
			<span className="text-ink-3">{t("capacity", { n: choice.maxParty })}</span>
			<span className={cx("block", choice.kind === "open" ? "text-ink-2" : "font-semibold text-warn")}>
				{choice.kind === "shared"
					? t("sharedSeat", { used: seated, left: choice.maxParty - seated })
					: choice.kind === "short"
						? t("until", { time: time(nowMs + choice.minutes! * 60_000), n: choice.minutes! })
						: choice.nextMs === null
							? t("noNext")
							: minutesUntil(choice.nextMs, nowMs) > FAR_MINUTES
								? t("nextFar", { time: time(choice.nextMs) })
								: t("next", { time: time(choice.nextMs), n: minutesUntil(choice.nextMs, nowMs) })}
			</span>
		</span>
	);
}

/** 空いた卓が無い。待つと何時ごろ入れるかを、その場で答えられるようにする */
function NoTable({
	state,
	partySize,
	nowMs,
	time,
	children,
}: {
	state: LedgerState;
	partySize: number;
	nowMs: number;
	time: (ms: number) => string;
	children: React.ReactNode;
}) {
	const t = useT(seatNowMessages);
	const next = useMemo(
		() =>
			slotsOf(state, { nowMs, channel: "staff", partySize }).slots.find(
				(slot) => slot.isAvailable && slot.startMs >= nowMs,
			),
		[state, partySize, nowMs],
	);
	return (
		<div className="flex flex-col items-start gap-3 border-y border-line py-5">
			<p className="text-section font-bold">{t("noTable", { n: partySize })}</p>
			<p className="text-ink-2">
				{next && t("noTableNext", { time: time(next.startMs) })}
				{children && t("noTableBody")}
			</p>
			{children}
		</div>
	);
}
