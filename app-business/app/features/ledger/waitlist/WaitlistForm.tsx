import { periodsFor } from "@shared/domain/availability";
import type { LedgerCommand } from "@shared/domain/ledger/commands";
import { slotsOf } from "@shared/domain/ledger/select";
import type { LedgerState } from "@shared/domain/ledger/types";
import { toInstant } from "@shared/domain/serviceDate";
import { useMemo, useState } from "react";
import { useT } from "../../../lib/i18n";
import { toE164 } from "../../../lib/phone";
import { formatTime } from "../../../lib/time";
import { useLedger } from "../../../offline";
import { Button, Field, Input, Select, Sheet, TimeField } from "../../../ui";
import { uiMessages } from "../../../ui/messages";
import { PartyPicker } from "../booking/PartyPicker";
import { ledgerMessages } from "../messages";
import { useLedgerActions } from "../useLedgerActions";
import { estimateWaits, queueOf } from "./estimate";
import { waitlistMessages } from "./messages";

const ANY = "any";
type Kind = "walk_in" | "cancellation";

/** 順番待ち・キャンセル待ちの登録。人数と名前だけで済み、店頭では «何時ごろ案内できるか» をその場で答えられる */
export function WaitlistForm({
	state,
	nowMs,
	kind,
	partySize: initialParty = 2,
	onClose,
	onSeatNow,
}: {
	state: LedgerState;
	nowMs: number;
	kind: Kind;
	partySize?: number;
	onClose: () => void;
	/** 待たずに入れるとき、卓への案内に移る */
	onSeatNow?: () => void;
}) {
	const t = useT(waitlistMessages);
	const shared = useT(ledgerMessages);
	const ui = useT(uiMessages);
	const ledger = useLedger();
	const { run } = useLedgerActions(state.serviceDate);
	const [id] = useState(() => crypto.randomUUID());
	const [partySize, setPartySize] = useState(initialParty);
	const [name, setName] = useState("");
	const [phone, setPhone] = useState("");
	const [seatTypeId, setSeatTypeId] = useState<string>(ANY);
	const hours = useMemo(() => hoursOf(state), [state]);
	const [range, setRange] = useState(() => defaultRange(state, hours, nowMs));
	const [errors, setErrors] = useState<{ name?: string; phone?: string }>({});
	const [isBusy, setIsBusy] = useState(false);
	const isWalkIn = kind === "walk_in";
	const instant = (minute: number) => toInstant(state.serviceDate, minute, state.timeZone).getTime();
	const commandOf = (guestName: string, guestPhoneE164: string | null): LedgerCommand => ({
		type: "waitlist.add",
		entry: {
			id,
			kind,
			partySize,
			guestName,
			guestPhoneE164,
			seatTypeId: seatTypeId === ANY ? null : seatTypeId,
			...(isWalkIn ? {} : { desiredFromMs: instant(range.from), desiredToMs: instant(range.to) }),
		},
	});
	const save = async () => {
		const guestName = name.trim();
		const e164 = phone.trim() ? toE164(phone) : null;
		const found = {
			...(guestName ? {} : { name: t("nameError") }),
			...(phone.trim() && !e164 ? { phone: t("phoneError") } : {}),
		};
		setErrors(found);
		if (Object.keys(found).length > 0) {
			// 登録できない理由の欄へ、そのまま入力を続けられるようにする
			requestAnimationFrame(() => document.querySelector<HTMLElement>("[aria-invalid='true']")?.focus());
			return;
		}
		setIsBusy(true);
		const who = shared("nameSuffix", { name: guestName });
		const isDone = await run(commandOf(guestName, e164), {
			done: (after) => {
				const ticketNo = after.waitlist[id]?.ticketNo;
				return ticketNo ? t("addedTicket", { who, no: String(ticketNo) }) : t("added", { who });
			},
		});
		setIsBusy(false);
		if (isDone) onClose();
	};
	// 待ち時間は、列の最後に並んだものとして出す
	const minute = Math.floor(nowMs / 60_000) * 60_000;
	const estimate = useMemo(() => {
		if (!isWalkIn) return null;
		const preview = ledger.preview(
			{
				type: "waitlist.add",
				entry: { id, kind, partySize, guestName: "-", seatTypeId: seatTypeId === ANY ? null : seatTypeId },
			},
			state.serviceDate,
		);
		if (!preview.ok) return null;
		return estimateWaits(preview.after, queueOf(preview.after), minute).get(id) ?? null;
	}, [isWalkIn, ledger, id, kind, partySize, seatTypeId, state.serviceDate, minute]);
	const seatTypes = [...state.seatTypes].sort((a, b) => a.sortOrder - b.sortOrder);
	return (
		<Sheet
			isOpen
			onClose={onClose}
			title={t(isWalkIn ? "formTitle" : "formTitleCancellation")}
			footer={
				<>
					<Button size="l" onClick={onClose}>
						{ui("back")}
					</Button>
					<Button size="l" variant="primary" className="flex-1" isBusy={isBusy} onClick={() => void save()}>
						{t("submit")}
					</Button>
				</>
			}>
			<form
				className="flex flex-col gap-5"
				onSubmit={(event) => {
					event.preventDefault();
					void save();
				}}>
				<Field label={t("partyLabel")}>
					<PartyPicker value={partySize} onChange={setPartySize} />
				</Field>
				{estimate && (
					<div
						className="flex min-h-14 items-center justify-between gap-3 border-y border-line py-2"
						aria-live="polite">
						<p>
							<span className="block text-note text-ink-3">{t("estimate")}</span>
							<span className="text-section font-bold">
								{estimate.kind === "now"
									? t("estimateNow")
									: estimate.kind === "at"
										? t("estimateAt", { time: formatTime(estimate.ms, state.timeZone, state.settings.dayEndHour) })
										: t("estimateNone")}
							</span>
						</p>
						{estimate.kind === "now" && onSeatNow && <Button onClick={onSeatNow}>{t("seatNow")}</Button>}
					</div>
				)}
				{!isWalkIn && (
					<div className="grid grid-cols-2 gap-3">
						<Field label={t("from")}>
							<TimeField
								value={range.from}
								from={hours.from}
								to={hours.to}
								step={state.settings.slotMinutes}
								onChange={(from) => setRange((current) => ({ from, to: Math.max(from, current.to) }))}
							/>
						</Field>
						<Field label={t("to")}>
							<TimeField
								value={range.to}
								from={range.from}
								to={hours.to}
								step={state.settings.slotMinutes}
								onChange={(to) => setRange((current) => ({ ...current, to }))}
							/>
						</Field>
					</div>
				)}
				<Field label={t("name")} error={errors.name} isRequired>
					<Input
						value={name}
						maxLength={80}
						autoComplete="off"
						onChange={(event) => {
							setName(event.target.value);
							setErrors((current) => ({ ...current, name: undefined }));
						}}
					/>
				</Field>
				<Field
					label={t("namePhone")}
					hint={t(isWalkIn ? "phoneHint" : "phoneHintCancellation")}
					error={errors.phone}
					showOptional>
					<Input
						value={phone}
						inputMode="tel"
						autoComplete="off"
						maxLength={20}
						onChange={(event) => {
							setPhone(event.target.value);
							setErrors((current) => ({ ...current, phone: undefined }));
						}}
					/>
				</Field>
				{seatTypes.length > 1 && (
					<Field label={t("seatTypeLabel")}>
						<Select
							value={seatTypeId}
							options={[
								{ value: ANY, label: t("anySeat") },
								...seatTypes.map((seat) => ({ value: seat.id, label: seat.name })),
							]}
							onChange={setSeatTypeId}
						/>
					</Field>
				)}
				<button type="submit" className="sr-only" tabIndex={-1} aria-hidden="true">
					{t("submit")}
				</button>
			</form>
		</Sheet>
	);
}

/** その日の最初の入店から最後の入店まで。休業日でも選べるように、ふだんの夜の時間を出す */
function hoursOf(state: LedgerState): { from: number; to: number } {
	const periods = periodsFor(state.periods, state.serviceDate, state.overrides, {
		isHoliday: state.isHoliday,
		rule: state.settings.holidayRule,
	});
	if (periods.length === 0) return { from: 17 * 60, to: 22 * 60 };
	return {
		from: Math.min(...periods.map((period) => period.startMinute)),
		to: Math.max(...periods.map((period) => period.lastEntryMinute)),
	};
}
/** 満席の時間が続く所を最初から選んでおく。無ければ、これからの 2 時間 */
function defaultRange(state: LedgerState, hours: { from: number; to: number }, nowMs: number) {
	const { slots } = slotsOf(state, { nowMs, channel: "staff", partySize: 2 });
	const coming = slots.filter((slot) => slot.startMs >= nowMs);
	const from = Math.min(hours.to, (coming.find((slot) => !slot.isAvailable) ?? coming[0])?.minute ?? hours.from);
	return { from, to: Math.min(hours.to, from + 120) };
}
