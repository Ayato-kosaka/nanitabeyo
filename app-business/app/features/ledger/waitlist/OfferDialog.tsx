import type { LedgerState, WaitlistEntry } from "@shared/domain/ledger/types";
import { useMemo, useState } from "react";
import { useT } from "../../../lib/i18n";
import { useStore } from "../../../lib/store";
import { formatTime } from "../../../lib/time";
import { Button, ChipGroup, Dialog } from "../../../ui";
import { uiMessages } from "../../../ui/messages";
import { newReservationCode } from "../booking/newReservationCode";
import { useComputed } from "../compute/useComputed";
import { ledgerMessages } from "../messages";
import { useLedgerActions } from "../useLedgerActions";
import { hasEmailOf } from "./email";
import { waitlistMessages } from "./messages";

/** キャンセル待ちのお客様へ、空いた席を期限つきで確保して案内する */
export function OfferDialog({
	state,
	entry,
	nowMs,
	onClose,
}: {
	state: LedgerState;
	entry: WaitlistEntry;
	nowMs: number;
	onClose: () => void;
}) {
	const t = useT(waitlistMessages);
	const shared = useT(ledgerMessages);
	const ui = useT(uiMessages);
	const { run } = useLedgerActions(state.serviceDate);
	const [ids] = useState(() => ({ reservationId: crypto.randomUUID(), code: newReservationCode() }));
	const [isBusy, setIsBusy] = useState(false);
	const minute = Math.floor(nowMs / 60_000) * 60_000;
	const args = useMemo((): [string, number] => [entry.id, minute], [entry.id, minute]);
	const { answer } = useComputed("offer", state, args);
	const slots = answer?.result ?? [];
	const [picked, setPicked] = useState<string | null>(null);
	const value = slots.some((slot) => String(slot.startMs) === picked) ? picked! : String(slots[0]?.startMs ?? "");
	const time = (ms: number) => formatTime(ms, state.timeZone, state.settings.dayEndHour);
	const who = shared("nameSuffix", { name: entry.guestName });
	const isWithoutEmail = hasEmailOf(entry, useStore().can("guest:read_contact")) === false;
	const submit = async () => {
		const startMs = Number(value);
		setIsBusy(true);
		const isDone = await run(
			{ type: "waitlist.notify", id: entry.id, offer: { ...ids, startMs } },
			{ done: t("offerDone", { who, time: time(startMs) }) },
		);
		setIsBusy(false);
		if (isDone) onClose();
	};
	return (
		<Dialog
			isOpen
			onClose={onClose}
			title={t("offerTitle", { who })}
			footer={
				<>
					<Button onClick={onClose}>{ui("back")}</Button>
					{slots.length > 0 && (
						<Button variant="primary" isBusy={isBusy} onClick={() => void submit()}>
							{t("offerSubmit", { time: time(Number(value)) })}
						</Button>
					)}
				</>
			}>
			<div className="flex flex-col gap-4">
				<p>{t(isWithoutEmail ? "offerLeadNoEmail" : "offerLead", { n: state.settings.waitlistOfferMinutes })}</p>
				{slots.length > 0 ? (
					<ChipGroup
						label={t("offerTimes")}
						value={value}
						onChange={setPicked}
						options={slots.map((slot) => ({ value: String(slot.startMs), label: time(slot.startMs) }))}
					/>
				) : (
					<p className="font-semibold">{t(answer ? "openNone" : "checking")}</p>
				)}
			</div>
		</Dialog>
	);
}
