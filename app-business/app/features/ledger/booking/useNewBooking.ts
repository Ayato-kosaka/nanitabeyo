import { useCallback, useDeferredValue, useMemo, useState } from "react";
import type { ReservationCreate } from "@shared/domain/ledger/commands";
import type { LedgerState } from "@shared/domain/ledger/types";
import { formatDateShort, formatTime } from "../../../lib/time";
import { useLocale, useT } from "../../../lib/i18n";
import { formatPhone, toE164 } from "../../../lib/phone";
import {
	useLedger,
	useLedgerDay,
	useNow,
	useReasonText,
	useSyncStatus,
	useToday,
	type GuestMatch,
	type PreviewResult,
} from "../../../offline";
import { ledgerMessages } from "../messages";
import { tableNames } from "../tableSet";
import { useLedgerActions, withOverride } from "../useLedgerActions";
import type { NewReservationDraft } from "../useLedgerDate";
import { createCommandOf, emptyDraft, type BookingDraft } from "./draft";
import { bookingMessages } from "./messages";
import { newReservationCode } from "./newReservationCode";
import { offlineAnswer, placementOf, seatsAfter, type OfflineAnswer, type Placement } from "./placement";
import { defaultMinute } from "./defaultMinute";
import { useDaySlots } from "./useDaySlots";

export type BookingView = {
	state: LedgerState;
	draft: BookingDraft;
	placement: Placement;
	preview: PreviewResult;
	seatedAt: readonly string[];
	offline: OfflineAnswer | null;
	duplicate: { id: string; who: string } | null;
};

/**
 * 予約を 1 件入れる。右から出る面（台帳の上）と、1 枚の画面（ホームや顧客から）が同じ中身を使う。
 */
export function useNewBooking(
	preset: NewReservationDraft & { date: string; partySize?: number | null; guest?: GuestMatch | null },
) {
	const t = useT(bookingMessages);
	const shared = useT(ledgerMessages);
	const locale = useLocale();
	const reasonText = useReasonText();
	const ledger = useLedger();
	const today = useToday();
	const nowMs = useNow();
	const { connection, syncedMs } = useSyncStatus();
	const [date, setDate] = useState(preset.date);
	const day = useLedgerDay(date);
	const { state } = day;
	// 写しから読んだ日はその写しの時刻、開いている間に届いた日は最後につながった時刻
	const asOfMs = day.savedMs ?? syncedMs;
	const { run } = useLedgerActions(date);
	// 重ね押しや送り直しでも 1 件になるように、開いている間は同じ ID を使う
	const [ids] = useState(() => ({ id: crypto.randomUUID(), code: newReservationCode() }));
	const [guest, setGuest] = useState<GuestMatch | null>(preset.guest ?? null);
	const [errors, setErrors] = useState<{ name?: string; phone?: string }>({});
	const [isBusy, setIsBusy] = useState(false);

	const presetTable = preset.tableId ? state?.tables[preset.tableId] : undefined;
	const [patch, setPatch] = useState<Partial<BookingDraft>>(() => (preset.guest ? guestPatch({}, preset.guest) : {}));
	const isLoaded = state !== null;
	const [picked, setPicked] = useState<{ date: string; minute: number } | null>(null);
	const draft = useMemo(() => {
		if (!isLoaded) return null;
		const first = {
			partySize:
				preset.partySize || (presetTable ? Math.min(Math.max(2, presetTable.minParty), presetTable.maxParty) : 2),
			minute: picked?.minute ?? 0,
			tableId: date === preset.date ? (presetTable?.id ?? null) : null,
		};
		return { ...emptyDraft(first), ...patch };
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [isLoaded, date, picked, patch]);
	// 1 日分の空きは別のスレッドで計算する。計算している間は、1 つ前の結果を表示したままにする
	const ready = useDaySlots(state, useDeferredValue(draft), nowMs);
	const isTimed = picked?.date === date;
	// 最初の時刻は、日ごとに 1 回だけ決める。ほかの人が予約を入れるたびに動くと、読み上げた時刻と違ってしまう
	if (ready && !isTimed && ready.state === state) {
		const minute = preset.minute ?? defaultMinute(ready.state, ready.nowMs, date === today, ready.draft);
		setPicked({ date, minute });
	}
	const view = useMemo((): Omit<BookingView, "draft" | "duplicate"> | null => {
		if (!ready || !isLoaded || !picked) return null;
		const { state, draft, nowMs } = ready;
		const placement = placementOf(state, draft, nowMs);
		const command = createCommandOf(state, draft, placement.chosen, ids);
		const preview = ledger.preview(command, state.serviceDate);
		const seatedAt = seatsAfter(preview, ids.id);
		return {
			state,
			placement,
			preview,
			seatedAt,
			offline:
				connection === "online"
					? null
					: offlineAnswer(
							state,
							{ tableIds: seatedAt, remainingTables: placement.judged.remainingTables },
							asOfMs,
							nowMs,
						),
		};
	}, [ready, isLoaded, picked, ledger, ids, connection, asOfMs]);

	const change = useCallback((next: Partial<BookingDraft>) => {
		setPatch((current) => {
			const merged = { ...current, ...next };
			// コースの数は、変えていなければ人数に合わせて動く
			if (next.partySize !== undefined && current.courses && !next.courses) {
				merged.courses = current.courses.map((order) =>
					order.quantity === (current.partySize ?? 2) ? { ...order, quantity: next.partySize! } : order,
				);
			}
			if (next.partySize !== undefined && (current.childCount ?? 0) > next.partySize) {
				merged.childCount = next.partySize;
			}
			return merged;
		});
		if ("name" in next || "phone" in next) {
			setErrors((current) => ({
				name: "name" in next ? undefined : current.name,
				phone: "phone" in next ? undefined : current.phone,
			}));
		}
	}, []);
	const pickGuest = useCallback((next: GuestMatch | null) => {
		setGuest(next);
		setPatch((current) =>
			next ? { ...current, ...guestPatch(current, next) } : { ...current, guestId: null, name: "" },
		);
		setErrors({});
	}, []);

	const phoneE164 = draft ? toE164(draft.phone) : null;
	const same =
		state && phoneE164
			? Object.values(state.reservations).find(
					(row) =>
						row.guestPhoneE164 === phoneE164 && ["hold", "requested", "confirmed", "seated"].includes(row.status),
				)
			: undefined;

	const isForced = view !== null && !view.preview.ok;
	const save = async (): Promise<string | null> => {
		if (!state || !draft || !isTimed) return null;
		const nextErrors = {
			name: draft.name.trim() === "" ? t("nameRequired") : undefined,
			phone:
				draft.phone.trim() !== "" && !phoneE164
					? t("badPhone")
					: view?.offline === "callback" && !phoneE164
						? t("callbackPhone")
						: undefined,
		};
		setErrors(nextErrors);
		if (nextErrors.name || nextErrors.phone) return null;
		// 打ってすぐ押しても、いまの入力で判定する（表示は少し遅れて追いつく）
		const { chosen } = placementOf(state, draft, nowMs);
		let command: ReservationCreate = createCommandOf(state, draft, chosen, ids);
		const judged = ledger.preview(command, date);
		// 「確認のうえ登録する」と表示したボタンを押したので、もう一度は聞かない
		if (!judged.ok && judged.reason.canOverride) {
			// 理由をまだ表示していない（計算の途中で押した）ときは、表示されてから選択してもらう
			if (!isForced) return null;
			command = (withOverride(command, shared("overrideReason")) as ReservationCreate | null) ?? command;
		}
		setIsBusy(true);
		const isSaved = await run(command, {
			done: (after) => {
				const tables = tableNames(
					after,
					(after.seats[ids.id] ?? []).map((seat) => seat.tableId),
				);
				const day_ = date === preset.date ? "" : formatDateShort(date, locale);
				return t("created", {
					name: draft.name.trim(),
					to: [day_, tables || shared("unassigned")].filter(Boolean).join(" "),
				});
			},
		});
		setIsBusy(false);
		return isSaved ? ids.id : null;
	};

	return {
		id: ids.id,
		date,
		setDate: (next: string) => {
			setDate(next);
			// 別の日の同じ卓が空いているとは限らない
			setPatch((current) => ({ ...current, tableId: null }));
		},
		day,
		today,
		nowMs,
		guest,
		pickGuest,
		change,
		errors,
		/** 日付を変更した直後は、その日の空きが分かるまで登録できない */
		isBusy: isBusy || !isTimed,
		save,
		/** 卓が 1 つも無い店。空きを答えられないので、先に卓を登録してもらう */
		needsTables: state !== null && Object.keys(state.tables).length === 0,
		/** 規則で断られ、店の判断でも超えられない */
		blockedReason:
			view && !view.preview.ok && !view.preview.reason.canOverride ? reasonText(view.preview.reason, state) : null,
		saveLabel: isForced
			? t("saveAnyway")
			: view && view.offline && view.offline !== "confirm"
				? t(view.offline === "callback" ? "saveCallback" : "saveTentative")
				: view && view.seatedAt.length === 0
					? t("saveWait")
					: t("save"),
		view: view &&
			draft && {
				...view,
				draft,
				duplicate: same
					? { id: same.id, who: `${timeText(state!, same.startMs)} ${same.guestName ?? ""}`.trim() }
					: null,
			},
	};
}
export type NewBooking = ReturnType<typeof useNewBooking>;

/** 名簿の人を写す。いま聞いて打ったアレルギーと札は消さない */
function guestPatch(current: Partial<BookingDraft>, guest: GuestMatch): Partial<BookingDraft> {
	return {
		guestId: guest.id,
		name: guest.name || (current.name ?? ""),
		phone: guest.phoneE164 ? formatPhone(guest.phoneE164) : (current.phone ?? ""),
		allergies: [...new Set([...(current.allergies ?? []), ...guest.allergies])],
		tags: [...new Set([...(current.tags ?? []), ...guest.tags])],
	};
}

const timeText = (state: LedgerState, ms: number) => formatTime(ms, state.timeZone, state.settings.dayEndHour);
