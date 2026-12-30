import type { GuestAlternatives, GuestBookingPage, GuestSlots } from "@shared/contracts/guestBooking";
import { USUAL_MINUTE } from "@shared/domain/guestBooking";
import { addDays } from "@shared/domain/serviceDate";
import React, { useEffect, type ReactNode } from "react";
import { StyleSheet, Text, View } from "react-native";
import type { Palette } from "@/constants/Palette";
import { useThemedStyles } from "@/contexts/ThemeProvider";
import { Alternatives } from "@/features/booking/components/Alternatives";
import { CallStore } from "@/features/booking/components/CallStore";
import { DayStrip } from "@/features/booking/components/DayStrip";
import { Block, Notice, SecondaryButton } from "@/features/booking/components/parts";
import { PartyPicker } from "@/features/booking/components/PartyPicker";
import { hasOpenSlot, isOpenSlot, TimeGrid, TimeGridSkeleton } from "@/features/booking/components/TimeGrid";
import type { BookingApi, PartyChoice } from "@/features/booking/hooks/useBookingApi";
import { useLoad } from "@/features/booking/hooks/useLoad";
import { useBookingFormat } from "@/features/booking/lib/format";
import { bookingProblem } from "@/features/booking/lib/problem";
import { useNeedsEmail } from "@/features/booking/lib/useNeedsEmail";
import i18n from "@/lib/i18n";

const emptyTitleOf = ({ dayReason, slots }: GuestSlots) =>
	dayReason === "closed_day"
		? "dayClosedTitle"
		: dayReason === "full" || slots.some((slot) => slot.reason === "full")
			? "dayFullTitle"
			: "dayNoneTitle";

/** 人数 → 日 → 時刻。時刻を押したところで席を押さえ、次の画面へ進む */
export function TimeStep({
	api,
	page,
	party,
	onParty,
	date,
	onDate,
	wanted,
	chosenMs,
	isBusy,
	problem,
	round,
	isTaking,
	onTakeWanted,
	onPick,
	onPickSeat,
	onPickStore,
	onWait,
}: {
	api: BookingApi;
	page: GuestBookingPage;
	party: PartyChoice;
	onParty: (party: { partySize: number; childCount: number }) => void;
	date: string | null;
	onDate: (date: string) => void;
	/** 入りたい時刻。埋まっていれば、近い案を先に出す */
	wanted: number | null;
	chosenMs: number | null;
	isBusy: boolean;
	problem: ReactNode;
	/** 押さえに失敗したら増える。時刻の一覧を読み直す */
	round: number;
	/** 店のページで時刻を押してきた人。同じ時刻をもう一度押させず、`wanted` をそのまま押さえる */
	isTaking: boolean;
	/** `wanted` の時刻が開いていなければ null */
	onTakeWanted: (pick: { startMs: number; isShortStay: boolean } | null) => void;
	onPick: (startMs: number, isShortStay: boolean) => void;
	onPickSeat: (seatTypeId: string) => void;
	onPickStore: (store: GuestAlternatives["stores"][number]) => void;
	onWait: () => void;
}) {
	const styles = useThemedStyles(createStyles);
	const format = useBookingFormat();
	const needsEmail = useNeedsEmail();
	const partyKey = JSON.stringify(party);

	// 日をまだ選んでいない人には、いちばん早く空いている日を開く。休みの日の空の画面から始めない
	const lastLooked = addDays(page.firstDate, 13) < page.lastDate ? addDays(page.firstDate, 13) : page.lastDate;
	const opening = useLoad(date === null ? `${page.key}|${partyKey}` : null, (signal) =>
		api.calendar(page.key, party, { from: page.firstDate, to: lastLooked }, signal),
	);
	const { data: openDays, error: openError } = opening;
	useEffect(() => {
		if (date !== null || (!openDays && !openError)) return;
		onDate(openDays?.days.find(({ state }) => state === "available" || state === "few")?.date ?? page.firstDate);
	}, [date, openDays, openError, onDate, page.firstDate]);

	const slots = useLoad(date && `${page.key}|${partyKey}|${date}|${wanted}|${round}`, (signal) =>
		api.slots(page.key, party, date!, wanted, signal),
	);
	const day = slots.isStale ? null : slots.data;
	useEffect(() => {
		if (!isTaking || !day) return;
		const slot = day.slots.find(({ minute }) => minute === wanted);
		onTakeWanted(slot && isOpenSlot(slot) ? { startMs: slot.startMs, isShortStay: !slot.isAvailable } : null);
	}, [day, isTaking, onTakeWanted, wanted]);
	const isEmpty = day !== null && !hasOpenSlot(day.slots);
	const isWantedTaken =
		day !== null && wanted !== null && !day.slots.some((slot) => slot.minute === wanted && isOpenSlot(slot));
	// 希望の時刻を聞いていない満席の日は、夕食の頃に近い案を出す
	const near = useLoad(isEmpty && wanted === null ? `${page.key}|${partyKey}|${date}` : null, (signal) =>
		api.slots(page.key, party, date!, USUAL_MINUTE, signal),
	);
	const alternatives = day?.alternatives ?? (near.isStale ? null : near.data?.alternatives) ?? null;
	const canWait = page.isWaitlistOpen && (alternatives?.canWait ?? false);

	return (
		<>
			<Block title={i18n.t("Booking.party")}>
				<PartyPicker {...party} min={page.minParty} max={page.maxParty} onChange={onParty} />
			</Block>
			<Block title={i18n.t("Booking.date")}>
				<DayStrip
					api={api}
					storeKey={page.key}
					party={party}
					firstDate={page.firstDate}
					lastDate={page.lastDate}
					value={date}
					onChange={onDate}
				/>
			</Block>
			<Block title={i18n.t("Booking.time")} aside={date ? format.date(date) : undefined}>
				{problem}
				{slots.error ? (
					<Notice tone="danger">
						<Text style={styles.problem}>{bookingProblem(slots.error)}</Text>
						<SecondaryButton label={i18n.t("Common.retry")} onPress={slots.reload} testID="booking-slots-retry" />
					</Notice>
				) : day === null || date === null || isTaking ? (
					<TimeGridSkeleton />
				) : (
					<View style={styles.times}>
						{isEmpty || isWantedTaken ? (
							<>
								<Text style={styles.emptyTitle} accessibilityLiveRegion="polite" testID="booking-day-empty">
									{isEmpty
										? i18n.t(`Booking.${emptyTitleOf(day)}`, { date: format.date(date) })
										: i18n.t("Booking.slotGoneTitle", { time: format.clock(wanted!) })}
								</Text>
								{alternatives ? (
									<Alternatives
										alternatives={isEmpty ? alternatives : { ...alternatives, days: [], stores: [] }}
										isBusy={isBusy}
										onPickTime={(startMs) => onPick(startMs, false)}
										onPickSeat={onPickSeat}
										onPickStore={onPickStore}
										onWait={canWait ? onWait : undefined}
									/>
								) : null}
							</>
						) : null}
						{!isEmpty ? (
							<>
								<TimeGrid
									slots={day.slots}
									chosenMs={chosenMs}
									isBusy={isBusy}
									onPick={(pick) => onPick(pick.startMs, pick.isShortStay)}
								/>
								<Text style={styles.hint}>
									{i18n.t(
										page.confirmMode !== "request"
											? "Booking.timeHint"
											: needsEmail
												? "Booking.requestNote"
												: "Booking.requestNoteApp",
									)}
								</Text>
							</>
						) : page.storePhone ? (
							<CallStore phone={page.storePhone} />
						) : null}
					</View>
				)}
			</Block>
		</>
	);
}

const createStyles = (c: Palette) =>
	StyleSheet.create({
		times: { gap: 18 },
		emptyTitle: { fontSize: 15, lineHeight: 22, fontWeight: "700", color: c.textPrimaryAlt },
		hint: { fontSize: 13, lineHeight: 19, color: c.textSecondary },
		problem: { fontSize: 14, lineHeight: 21, color: c.dangerEmphasis },
	});
