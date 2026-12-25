import type { GuestReservation } from "@shared/contracts/guestBooking";
import { USUAL_MINUTE } from "@shared/domain/guestBooking";
import { Clock } from "lucide-react-native";
import React, { useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { ProseText } from "@/components/BalancedText";
import { RetryButton } from "@/components/RetryButton";
import type { Palette } from "@/constants/Palette";
import { useThemedStyles } from "@/contexts/ThemeProvider";
import { Alternatives, hasNoAlternative } from "@/features/booking/components/Alternatives";
import { BookingFrame } from "@/features/booking/components/BookingFrame";
import { LoadFailure } from "@/features/booking/components/BookingStates";
import { CallStore } from "@/features/booking/components/CallStore";
import { DayPicker } from "@/features/booking/components/DayPicker";
import { Block, Notice } from "@/features/booking/components/parts";
import { StoreLine } from "@/features/booking/components/StoreLine";
import { PartyPicker } from "@/features/booking/components/PartyPicker";
import { SubmitButton } from "@/features/booking/components/SubmitButton";
import { emptyTitleOf } from "@/features/booking/components/TimeStep";
import { hasOpenSlot, TimeGrid, TimeGridSkeleton } from "@/features/booking/components/TimeGrid";
import type { BookingApi } from "@/features/booking/hooks/useBookingApi";
import { useLoad } from "@/features/booking/hooks/useLoad";
import { useBookingFormat } from "@/features/booking/lib/format";
import { bookingProblem } from "@/features/booking/lib/problem";
import i18n from "@/lib/i18n";

/** 日時と人数の変更。現在の予約を上に表示したまま選び、変更後の内容を見てから確定する */
export function ChangeStep({
	api,
	token,
	booking,
	onBack,
	onChanged,
}: {
	api: BookingApi;
	token: string;
	booking: GuestReservation;
	onBack: () => void;
	onChanged: () => void;
}) {
	const styles = useThemedStyles(createStyles);
	const format = useBookingFormat();
	const storeKey = booking.storeKey ?? booking.storeId;
	const page = useLoad(storeKey, (signal) => api.page(storeKey, signal));
	const now = format.split(booking.startMs, booking.timeZone);
	const [party, setParty] = useState({ partySize: booking.partySize, childCount: booking.childCount });
	const [date, setDate] = useState(now.date);
	const [startMs, setStartMs] = useState(booking.startMs);
	const [isBusy, setIsBusy] = useState(false);
	const [problem, setProblem] = useState<unknown>(null);

	const { partySize } = party;
	const slots = useLoad(`${booking.id}|${partySize}|${date}`, (signal) =>
		api.changeSlots(token, { partySize, date, minute: null }, signal),
	);
	const day = slots.isStale ? null : slots.data;
	const isEmpty = day !== null && !hasOpenSlot(day.slots);
	const near = useLoad(isEmpty ? `${booking.id}|${partySize}|${date}` : null, (signal) =>
		api.changeSlots(token, { partySize, date, minute: now.minute || USUAL_MINUTE }, signal),
	);

	const isSameParty = partySize === booking.partySize && party.childCount === booking.childCount;
	const isOpen = day?.slots.some((slot) => slot.startMs === startMs && slot.isAvailable) ?? false;
	// 時刻を変えずに人数だけ変える人のために、いまの時刻は最初から選んである
	const picked = isOpen || (startMs === booking.startMs && isSameParty) ? startMs : null;
	const isSame = picked === booking.startMs && isSameParty;
	const found = near.isStale ? null : near.data?.alternatives;
	// 予約の変更では、ほかの店舗・ほかの席・キャンセル待ちへは移れない。
	// 人数を変えていなければ、現在と同じ日時も候補から除く（選んでも何も変わらない）
	const isOther = (slot: { startMs: number }) => !isSameParty || slot.startMs !== booking.startMs;
	const others = found && {
		times: found.times.filter(isOther),
		days: found.days.filter(isOther),
		seatTypes: [],
		stores: [],
		canWait: false,
	};
	const textOf = (ms: number, people: number) =>
		`${format.dateTime(ms, booking.timeZone)}${i18n.t("Booking.listSeparator")}${format.people(people)}`;
	const pickAlternative = (ms: number) => {
		setDate(format.split(ms, booking.timeZone).date);
		setStartMs(ms);
	};
	const save = async () => {
		if (picked === null) return;
		setIsBusy(true);
		setProblem(null);
		try {
			await api.change(token, {
				...(picked === booking.startMs ? {} : { startMs: picked }),
				...(isSameParty ? {} : party),
			});
			onChanged();
		} catch (failure) {
			setProblem(failure);
			slots.reload();
		} finally {
			setIsBusy(false);
		}
	};

	const { data: store } = page;
	return (
		<BookingFrame
			title={i18n.t("Booking.changeTitle")}
			onBack={onBack}
			testID="booking-change-screen"
			footer={
				store ? (
					<>
						{problem !== null ? <Notice tone="danger">{bookingProblem(problem)}</Notice> : null}
						<Text style={styles.next} accessibilityLiveRegion="polite" testID="booking-change-next">
							{picked === null || isSame
								? i18n.t("Booking.changePick")
								: `${i18n.t("Booking.changeTo")} ${textOf(picked, partySize)}`}
						</Text>
						<SubmitButton
							label={i18n.t("Booking.changeSubmit")}
							onPress={() => void save()}
							isBusy={isBusy}
							isDisabled={picked === null || isSame}
							testID="booking-change-submit"
						/>
					</>
				) : null
			}>
			{() =>
				page.error ? (
					<LoadFailure error={page.error} onRetry={page.reload} />
				) : !store ? (
					<TimeGridSkeleton />
				) : (
					<>
						<StoreLine
							api={api}
							storeName={booking.storeName}
							restaurantId={booking.restaurantId}
							note={`${i18n.t("Booking.changeNow")} ${textOf(booking.startMs, booking.partySize)}`}
						/>
						<PartyPicker
							{...party}
							min={Math.min(store.minParty, booking.partySize)}
							max={Math.max(store.maxParty, booking.partySize)}
							onChange={setParty}
						/>
						<DayPicker
							api={api}
							storeKey={storeKey}
							party={party}
							firstDate={store.firstDate < now.date ? store.firstDate : now.date}
							lastDate={store.lastDate > now.date ? store.lastDate : now.date}
							value={date}
							keepOpen={now.date}
							onChange={setDate}
						/>
						<Block icon={Clock} title={i18n.t("Booking.time")} aside={format.date(date)}>
							{slots.error ? (
								<Notice tone="danger">
									<ProseText style={styles.problem}>{bookingProblem(slots.error)}</ProseText>
									<RetryButton onPress={slots.reload} />
								</Notice>
							) : day === null ? (
								<TimeGridSkeleton />
							) : isEmpty ? (
								<View style={styles.empty}>
									<Text style={styles.emptyTitle}>
										{i18n.t(`Booking.${emptyTitleOf(day)}`, { date: format.date(date) })}
									</Text>
									{!others ? null : hasNoAlternative(others) ? (
										<>
											<ProseText style={styles.none} testID="booking-change-none">
												{i18n.t(store.storePhone ? "Booking.nearNoneCall" : "Booking.nearNone")}
											</ProseText>
											{store.storePhone ? <CallStore phone={store.storePhone} /> : null}
										</>
									) : (
										<Alternatives alternatives={others} isBusy={isBusy} onPickTime={pickAlternative} />
									)}
								</View>
							) : (
								<TimeGrid
									// 短い滞在の案は、変更では選べない（席の時間が黙って縮む）
									slots={day.slots.map((slot) => ({ ...slot, shortStay: null }))}
									chosenMs={picked}
									isBusy={isBusy}
									onPick={(pick) => setStartMs(pick.startMs)}
								/>
							)}
						</Block>
					</>
				)
			}
		</BookingFrame>
	);
}

const createStyles = (c: Palette) =>
	StyleSheet.create({
		next: { fontSize: 14, lineHeight: 21, fontWeight: "600", textAlign: "center", color: c.textPrimaryAlt },
		empty: { gap: 16 },
		emptyTitle: { fontSize: 15, lineHeight: 22, fontWeight: "700", color: c.textPrimaryAlt },
		none: { fontSize: 14, lineHeight: 21, color: c.textSecondaryStrong },
		problem: { fontSize: 14, lineHeight: 21, color: c.dangerEmphasis },
	});
