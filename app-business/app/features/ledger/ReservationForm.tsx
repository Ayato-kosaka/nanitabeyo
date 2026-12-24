import { slotsOf } from "@shared/domain/ledger/select";
import type { LedgerState } from "@shared/domain/ledger/types";
import { useDeferredValue, useMemo, useState } from "react";
import { useT } from "../../lib/i18n";
import { toE164 } from "../../lib/phone";
import { formatMinute, formatTime } from "../../lib/time";
import { useLedger, useReasonText, useToday } from "../../offline";
import { Button, ChipMultiGroup, Field, Input, Notice, Select, Sheet, Stepper, Textarea, TimeField } from "../../ui";
import { uiMessages } from "../../ui/messages";
import { COMMON_ALLERGENS, ledgerMessages } from "./messages";
import { createCommandOf, defaultMinute, newReservationCode } from "./newReservation";
import { tableNames, tableSetFor } from "./tableSet";
import { useLedgerActions } from "./useLedgerActions";
import type { NewReservationDraft } from "./useLedgerDate";

const AUTO = "auto";

/**
 * 電話を受けながら入れる。人数と時刻を決めた時点で «入る卓» が出て、入らないときは近い時刻をその場で出す。
 */
export function ReservationForm({
	state,
	nowMs,
	draft,
	onClose,
	onCreated,
}: {
	state: LedgerState;
	nowMs: number;
	draft: NewReservationDraft;
	onClose: () => void;
	onCreated: (id: string) => void;
}) {
	const t = useT(ledgerMessages);
	const ui = useT(uiMessages);
	const ledger = useLedger();
	const reasonText = useReasonText();
	const today = useToday();
	const { run } = useLedgerActions(state.serviceDate);
	// 重ね押しや送り直しでも 1 件になるように、開いている間は同じ ID を使う
	const [ids] = useState(() => ({ id: crypto.randomUUID(), code: newReservationCode() }));
	const draftTable = draft.tableId ? state.tables[draft.tableId] : undefined;
	const [partySize, setPartySize] = useState(
		draftTable ? Math.min(Math.max(2, draftTable.minParty), draftTable.maxParty) : 2,
	);
	const [minute, setMinute] = useState(
		() => draft.minute ?? defaultMinute(state, nowMs, state.serviceDate === today, partySize),
	);
	const [table, setTable] = useState<string>(draftTable?.id ?? AUTO);
	const [name, setName] = useState("");
	const [phone, setPhone] = useState("");
	const [allergies, setAllergies] = useState<string[]>([]);
	const [staffNote, setStaffNote] = useState("");
	const [errors, setErrors] = useState<{ name?: string; phone?: string }>({});
	const [isBusy, setIsBusy] = useState(false);

	const time = (ms: number) => formatTime(ms, state.timeZone, state.settings.dayEndHour);
	const seating = useDeferredValue(useMemo(() => ({ partySize, minute, table }), [partySize, minute, table]));
	const judged = useMemo(() => {
		const input = {
			...seating,
			tableIds: null,
			durationMinutes: null,
			name: "",
			phone: "",
			allergies: [],
			staffNote: "",
		};
		const auto = createCommandOf(state, input, ids);
		const { slots } = slotsOf(state, { nowMs, channel: "staff", partySize: seating.partySize });
		const slot = slots.find((item) => item.startMs === auto.startMs);
		const endMs = slot?.endMs ?? auto.startMs + state.settings.defaultDurationMinutes * 60_000;
		const tableIds =
			seating.table === AUTO
				? null
				: tableSetFor(state, seating.table, seating.partySize, { startMs: auto.startMs, endMs });
		const result = ledger.preview({ ...auto, tableIds }, state.serviceDate);
		const nearby = slots
			.filter((item) => item.isAvailable && item.startMs !== auto.startMs && item.startMs >= nowMs)
			.sort((a, b) => Math.abs(a.startMs - auto.startMs) - Math.abs(b.startMs - auto.startMs))
			.slice(0, 4)
			.sort((a, b) => a.startMs - b.startMs);
		return { result, slot, nearby, tableIds, startMs: auto.startMs, endMs };
	}, [state, seating, ids, nowMs, ledger]);
	const { result, slot, nearby, tableIds } = judged;
	const seatedAt = tableIds ?? slot?.tableIds ?? [];
	const isPlaced = result.ok && seatedAt.length > 0 && !(tableIds === null && slot?.isAvailable === false);
	const phoneE164 = toE164(phone);
	const duplicate =
		phoneE164 &&
		Object.values(state.reservations).find(
			(row) => row.guestPhoneE164 === phoneE164 && ["hold", "requested", "confirmed", "seated"].includes(row.status),
		);

	const periods = state.periods;
	const from = periods.length > 0 ? Math.min(...periods.map((period) => period.startMinute)) : 10 * 60;
	const to = periods.length > 0 ? Math.max(...periods.map((period) => period.endMinute)) : 24 * 60;

	const save = async () => {
		const nextErrors = {
			name: name.trim() === "" ? t("required", { field: t("name") }) : undefined,
			phone: phone.trim() !== "" && !phoneE164 ? t("badPhone") : undefined,
		};
		setErrors(nextErrors);
		if (nextErrors.name || nextErrors.phone) return;
		const command = createCommandOf(
			state,
			{ partySize, minute, tableIds, durationMinutes: null, name, phone, allergies, staffNote },
			ids,
		);
		setIsBusy(true);
		const isSaved = await run(command, {
			done: t("created", {
				name: name.trim(),
				to: seatedAt.length > 0 ? tableNames(state, seatedAt) : t("unassigned"),
			}),
			overrideLabel: t("saveAnyway"),
		});
		setIsBusy(false);
		if (isSaved) onCreated(ids.id);
	};

	return (
		<Sheet
			isOpen
			onClose={onClose}
			title={t("newTitle")}
			footer={
				<>
					<Button size="l" onClick={onClose}>
						{ui("back")}
					</Button>
					<Button size="l" variant="primary" isBusy={isBusy} onClick={() => void save()}>
						{t("save")}
					</Button>
				</>
			}>
			<form
				className="flex flex-col gap-5"
				onSubmit={(event) => {
					event.preventDefault();
					void save();
				}}>
				<div className="flex flex-wrap gap-x-5 gap-y-4">
					<Field label={t("partySize")}>
						<Stepper value={partySize} onChange={setPartySize} min={1} max={99} unit={t("party", { n: "" }).trim()} />
					</Field>
					<Field label={t("when")}>
						<TimeField value={minute} onChange={setMinute} from={from} to={to} step={state.settings.slotMinutes} />
					</Field>
					<Field label={t("table")}>
						<Select
							className="min-w-28"
							value={table}
							onChange={setTable}
							options={[
								{ value: AUTO, label: t("auto") },
								...Object.values(state.tables)
									.filter((row) => row.isActive)
									.sort((a, b) => a.sortOrder - b.sortOrder)
									.map((row) => ({ value: row.id, label: `${row.name}（${t("party", { n: row.maxParty })}）` })),
							]}
						/>
					</Field>
				</div>
				<div aria-live="polite" className="flex flex-col gap-3">
					<Notice tone={isPlaced ? "ok" : "warn"}>
						{isPlaced
							? t("willSeat", {
									table: tableNames(state, seatedAt),
									from: time(judged.startMs),
									to: time(judged.endMs),
								})
							: result.ok
								? t("willWait", {
										reason: slot?.reason
											? reasonText({ code: slot.reason, details: { partySize, startMs: judged.startMs } }, state)
											: "",
									})
								: reasonText(result.reason, state)}
					</Notice>
					{!isPlaced && nearby.length > 0 && (
						<div className="flex flex-wrap items-center gap-2">
							<span className="text-note font-semibold text-ink-3">{t("nearby")}</span>
							{nearby.map((item) => (
								<Button
									key={item.startMs}
									onClick={() => {
										setMinute(item.minute);
										setTable(AUTO);
									}}>
									{formatMinute(item.minute)}
								</Button>
							))}
						</div>
					)}
				</div>
				<Field label={t("name")} hint={t("nameHint")} error={errors.name}>
					<Input
						name="guest-name"
						autoComplete="off"
						value={name}
						onChange={(event) => {
							setName(event.target.value);
							setErrors((current) => ({ ...current, name: undefined }));
						}}
					/>
				</Field>
				<Field label={t("tel")} error={errors.phone}>
					<Input
						name="guest-phone"
						type="tel"
						inputMode="tel"
						autoComplete="off"
						value={phone}
						onChange={(event) => {
							setPhone(event.target.value);
							setErrors((current) => ({ ...current, phone: undefined }));
						}}
					/>
				</Field>
				{duplicate && (
					<Notice tone="warn">
						{t("duplicate", { who: `${time(duplicate.startMs)} ${duplicate.guestName || t("noName")}` })}
					</Notice>
				)}
				<Field label={t("allergy")} hint={t("allergyNone")}>
					<ChipMultiGroup
						label={t("allergy")}
						value={allergies}
						onChange={setAllergies}
						options={COMMON_ALLERGENS.map((item) => ({ value: item, label: item }))}
					/>
				</Field>
				<Field label={t("memo")}>
					<Textarea name="staff-note" value={staffNote} onChange={(event) => setStaffNote(event.target.value)} />
				</Field>
				{/* Enter で送れるように。見えるボタンは下に固定してある */}
				<button type="submit" className="sr-only" tabIndex={-1} aria-hidden="true">
					{t("save")}
				</button>
			</form>
		</Sheet>
	);
}
