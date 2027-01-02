import type { CourseOrder, ReservationUpdate } from "@shared/domain/ledger/commands";
import type { LedgerState, Reservation } from "@shared/domain/ledger/types";
import { useMemo, useState } from "react";
import { useT } from "../../../lib/i18n";
import { formatPhone, toE164 } from "../../../lib/phone";
import { useLedger, useLedgerDay, useNow } from "../../../offline";
import { changesOf, draftOf, emailOf, isEmailOk, startMsOf, type BookingDraft } from "../booking/draft";
import { bookingMessages } from "../booking/messages";
import { placementOf } from "../booking/placement";
import { useDaySlots } from "../booking/useDaySlots";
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
	const [errors, setErrors] = useState<{ phone?: string; email?: string }>({});
	const [isBusy, setIsBusy] = useState(false);
	/** 日時・人数の変更欄を開いているか */
	const [isOpen, setIsOpen] = useState(false);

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
	const needsSlots = isOpen || isScheduleChanged;
	const ready = useDaySlots(target.state, needsSlots ? draft : null, nowMs, { exceptId: row.id });
	/** 変更後の日の空き。別の日を選択した直後は、計算が終わるまで null */
	const placement = useMemo(
		() =>
			needsSlots && ready?.state.serviceDate === date
				? placementOf(ready.state, ready.draft, ready.nowMs, { exceptId: row.id })
				: null,
		[needsSlots, ready, date, row.id],
	);
	const schedule = useMemo(() => {
		if (!placement || !command || !isScheduleChanged) return null;
		return { placement, preview: ledger.preview(command, date) };
	}, [placement, command, isScheduleChanged, ledger, date]);

	const change = (next: Partial<BookingDraft>) => {
		setPatch((current) => ({ ...current, ...next }));
		if ("phone" in next) setErrors((current) => ({ ...current, phone: undefined }));
		if ("email" in next) setErrors((current) => ({ ...current, email: undefined }));
	};
	const discard = () => {
		setPatch({});
		setDate(state.serviceDate);
		setErrors({});
	};
	const save = async (): Promise<boolean> => {
		if (!command) return false;
		const nextErrors = {
			phone: draft.phone.trim() !== "" && !toE164(draft.phone) ? booking("badPhone") : undefined,
			email: isEmailOk(draft) ? undefined : booking("badEmail"),
		};
		setErrors(nextErrors);
		if (nextErrors.phone || nextErrors.email) return false;
		const judged = ledger.preview(command, date);
		// 理由をまだ表示していない（計算の途中で押した）ときは、表示されてから選択してもらう
		if (!judged.ok && isScheduleChanged && !schedule) return false;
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
		errors,
		/** メールアドレスの登録が無い予約に、形式の正しいアドレスを入力した */
		isAddingEmail: row.guestEmail === null && isEmailOk(draft) && emailOf(draft) !== null,
		/** お客様に変更を知らせる項目（API の digestOf と同じ） */
		isToldChange: command !== null && isToldChange(command.changes, before.courses),
		isOpen,
		setIsOpen,
		placement,
		schedule,
		isStuck,
	};
}
const quantitiesOf = (courses: readonly CourseOrder[]) =>
	courses.map(({ courseId, quantity }) => `${courseId}:${quantity}`).join();
const isToldChange = (changes: ReservationUpdate["changes"], courses: readonly CourseOrder[]) =>
	changes.startMs !== undefined ||
	changes.partySize !== undefined ||
	(changes.courses !== undefined && quantitiesOf(changes.courses) !== quantitiesOf(courses));

export type ReservationEdit = ReturnType<typeof useReservationEdit>;
