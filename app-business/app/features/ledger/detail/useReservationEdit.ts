import type { ReservationUpdate } from "@shared/domain/ledger/commands";
import type { LedgerState, Reservation } from "@shared/domain/ledger/types";
import { useMemo, useState } from "react";
import { useT } from "../../../lib/i18n";
import { formatPhone, toE164 } from "../../../lib/phone";
import { useLedger, useLedgerDay, useNow } from "../../../offline";
import { changesOf, draftOf, startMsOf, type BookingDraft } from "../booking/draft";
import { bookingMessages } from "../booking/messages";
import { placementOf } from "../booking/placement";
import { ledgerMessages } from "../messages";
import { useGuestLabel } from "../useGuestLabel";
import { useLedgerActions, withOverride } from "../useLedgerActions";
import { detailMessages } from "./messages";

const SCHEDULE = ["startMs", "partySize", "childCount", "durationMinutes", "seatTypeId", "courses"] as const;

/**
 * 1 件の内容を直す。直していない項目は、ほかの端末で変わったらそのまま新しい値に入れ替わる
 * （patch に «直した項目» だけを持つので、上書きが起きない）。
 */
export function useReservationEdit(state: LedgerState, row: Reservation, onMoved: (date: string) => void) {
	const t = useT(detailMessages);
	const booking = useT(bookingMessages);
	const shared = useT(ledgerMessages);
	const ledger = useLedger();
	const nowMs = useNow();
	const name = useGuestLabel()(row);
	const [date, setDate] = useState(state.serviceDate);
	const target = useLedgerDay(date);
	const { run } = useLedgerActions(date);
	const [patch, setPatch] = useState<Partial<BookingDraft>>({});
	const [phoneError, setPhoneError] = useState<string>();
	const [isBusy, setIsBusy] = useState(false);

	const before = useMemo(
		() => draftOf(state, row, row.guestPhoneE164 ? formatPhone(row.guestPhoneE164) : ""),
		[state, row],
	);
	const draft = useMemo(() => ({ ...before, ...patch }), [before, patch]);
	const command = useMemo((): ReservationUpdate | null => {
		if (!target.state) return null;
		const { changes, values } = changesOf(
			{ ...before, startMs: row.startMs },
			{ ...draft, startMs: startMsOf(target.state, draft.minute) },
		);
		// 予約の時刻が刻みの外（18:37 など）でも、触っていなければ変わったことにしない
		if (date === state.serviceDate && draft.minute === before.minute) {
			delete changes.startMs;
			delete values.startMs;
		}
		if (Object.keys(changes).length === 0) return null;
		return { type: "reservation.update", id: row.id, changes, base: { lockNo: row.lockNo, values } };
	}, [target.state, before, draft, row, date, state.serviceDate]);
	const isScheduleChanged = command !== null && SCHEDULE.some((field) => command.changes[field] !== undefined);
	const schedule = useMemo(() => {
		if (!target.state || !command || !isScheduleChanged) return null;
		return {
			placement: placementOf(target.state, draft, nowMs, row.id),
			preview: ledger.preview(command, date),
		};
	}, [target.state, command, isScheduleChanged, draft, nowMs, row.id, ledger, date]);

	const change = (next: Partial<BookingDraft>) => {
		setPatch((current) => ({ ...current, ...next }));
		if ("phone" in next) setPhoneError(undefined);
	};
	const discard = () => {
		setPatch({});
		setDate(state.serviceDate);
		setPhoneError(undefined);
	};
	const save = async (): Promise<boolean> => {
		if (!command) return false;
		if (draft.phone.trim() !== "" && !toE164(draft.phone)) {
			setPhoneError(booking("badPhone"));
			return false;
		}
		const judged = ledger.preview(command, date);
		const forced = !judged.ok && judged.reason.canOverride ? withOverride(command, shared("overrideReason")) : null;
		setIsBusy(true);
		const isSaved = await run(forced ?? command, { done: t("saved", { name }) });
		if (isSaved) {
			setPatch({});
			// 保存中の印が付いているうちに移る。先に外すと «保存していません» と止められる
			if (date !== state.serviceDate) onMoved(date);
		}
		setIsBusy(false);
		return isSaved;
	};
	/** 固定した卓が埋まっていて動かせないとき、固定を外してから当てる */
	const freeAndSave = async () => {
		const isFree = await run({
			type: "seating.lock",
			reservationId: row.id,
			lock: "none",
			base: { lockNo: row.lockNo },
		});
		if (isFree) await save();
	};
	const isStuck =
		schedule !== null &&
		!schedule.preview.ok &&
		row.lockKind === "table" &&
		schedule.preview.reason.code === "table_occupied";
	return {
		date,
		setDate,
		target,
		draft,
		change,
		discard,
		save,
		freeAndSave,
		isBusy,
		isDirty: command !== null || date !== state.serviceDate,
		phoneError,
		schedule,
		isStuck,
	};
}
export type ReservationEdit = ReturnType<typeof useReservationEdit>;
