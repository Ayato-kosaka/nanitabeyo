import type { GuestBookingSummary } from "@shared/contracts/guestBooking";
import { clampParty } from "@shared/domain/guestBooking";
import React, { useEffect, useState } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import { SkeletonShimmer } from "@/components/SkeletonShimmer";
import type { Palette } from "@/constants/Palette";
import { useThemedStyles } from "@/contexts/ThemeProvider";
import { DayStrip } from "@/features/booking/components/DayStrip";
import { Chip } from "@/features/booking/components/parts";
import { Stepper } from "@/features/booking/components/Stepper";
import { isOpenSlot, slotNote } from "@/features/booking/components/TimeGrid";
import type { BookingApi } from "@/features/booking/hooks/useBookingApi";
import { useLoad } from "@/features/booking/hooks/useLoad";
import { useBookingFormat } from "@/features/booking/lib/format";
import i18n from "@/lib/i18n";

type Open = Extract<GuestBookingSummary, { key: string }>;
export type ReserveChoice = { date?: string; minute?: number; partySize?: number };

/**
 * 店のページの «空いている時刻»。人数と日を変えると、時刻が変わる。時刻を押すと、その時刻で予約へ進む。
 *
 * 【設計】満席の日も «無い» で終わらせず、予約の画面（近い日の案・キャンセル待ち）へつなぐ。
 */
export function StoreAvailability({
	api,
	store,
	onPick,
	onReserve,
}: {
	api: BookingApi;
	store: Open;
	/** 選んでいる日と人数。画面下の «予約する» から進むときも、同じ日と人数で始めるため */
	onPick: (choice: ReserveChoice) => void;
	onReserve: (choice: ReserveChoice) => void;
}) {
	const styles = useThemedStyles(createStyles);
	const format = useBookingFormat();
	const [partySize, setPartySize] = useState(clampParty(store.next?.partySize ?? 2, store));
	const [date, setDate] = useState(store.next?.date ?? store.firstDate);
	useEffect(() => onPick({ date, partySize }), [date, onPick, partySize]);
	const slots = useLoad(`${store.key}|${partySize}|${date}`, (signal) =>
		api.slots(store.key, { partySize, childCount: 0 }, date, null, signal),
	);
	const isPending = slots.isLoading || slots.isStale;
	const open = isPending ? [] : (slots.data?.slots ?? []).filter(isOpenSlot);
	const people = format.people(partySize);
	return (
		<View style={styles.block} testID="restaurant-detail-availability">
			<View style={styles.header}>
				<Text style={styles.title} accessibilityRole="header">
					{i18n.t("Booking.openTimes")}
				</Text>
				<Stepper
					label={i18n.t("Booking.party")}
					text={people}
					canDecrease={partySize > store.minParty}
					canIncrease={partySize < store.maxParty}
					onStep={(delta) => setPartySize(partySize + delta)}
					testID="availability-party"
				/>
			</View>
			<DayStrip
				api={api}
				storeKey={store.key}
				party={{ partySize, childCount: 0 }}
				firstDate={store.firstDate}
				lastDate={store.lastDate}
				value={date}
				onChange={setDate}
			/>
			{isPending ? (
				<View style={styles.pending} accessibilityLabel={i18n.t("Booking.loading")}>
					{[0, 1, 2, 3].map((key) => (
						<SkeletonShimmer key={key} width={76} height={48} borderRadius={12} />
					))}
				</View>
			) : open.length > 0 ? (
				<ScrollView
					horizontal
					showsHorizontalScrollIndicator={false}
					style={styles.bleed}
					contentContainerStyle={styles.times}>
					{open.map((slot) => (
						<Chip
							key={slot.startMs}
							label={format.clock(slot.minute)}
							note={slotNote(slot)}
							accessibilityLabel={[
								format.date(date),
								format.clock(slot.minute),
								slotNote(slot),
								people,
								i18n.t("Booking.bookTitle"),
							]
								.filter(Boolean)
								.join(" ")}
							onPress={() => onReserve({ date, minute: slot.minute, partySize })}
							style={styles.time}
							testID={`availability-slot-${slot.minute}`}
						/>
					))}
				</ScrollView>
			) : (
				<View style={styles.none}>
					<Text style={styles.noneText} accessibilityLiveRegion="polite">
						{i18n.t(slots.error ? "Booking.openTimesFailed" : "Booking.openTimesNone", { date: format.date(date) })}
					</Text>
					{slots.error ? (
						<Chip label={i18n.t("Common.retry")} onPress={slots.reload} />
					) : (
						<Chip
							label={i18n.t("Booking.seeOthers")}
							onPress={() => onReserve({ date, partySize })}
							testID="availability-others"
						/>
					)}
				</View>
			)}
		</View>
	);
}

const createStyles = (c: Palette) =>
	StyleSheet.create({
		block: { gap: 12, paddingTop: 12 },
		header: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 },
		title: { flexShrink: 1, fontSize: 15, fontWeight: "700", color: c.textPrimaryAlt },
		pending: { flexDirection: "row", gap: 8, overflow: "hidden" },
		bleed: { marginHorizontal: -16 },
		times: { gap: 8, paddingHorizontal: 16 },
		time: { minWidth: 76, minHeight: 48 },
		none: { minHeight: 48, flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 10 },
		noneText: { flexShrink: 1, fontSize: 14, lineHeight: 21, color: c.textSecondaryStrong },
	});
