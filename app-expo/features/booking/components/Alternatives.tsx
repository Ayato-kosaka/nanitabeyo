import type { GuestAlternatives } from "@shared/contracts/guestBooking";
import React from "react";
import { StyleSheet, Text, View } from "react-native";
import type { Palette } from "@/constants/Palette";
import { useThemedStyles } from "@/contexts/ThemeProvider";
import { Chip, SecondaryButton } from "@/features/booking/components/parts";
import { useBookingFormat } from "@/features/booking/lib/format";
import i18n from "@/lib/i18n";

/** 候補が 1 つも無いか。キャンセル待ちは、候補が無くても登録できる */
export const hasNoAlternative = ({ times, days, seatTypes, stores }: GuestAlternatives): boolean =>
	times.length + days.length + seatTypes.length + stores.length === 0;

/** 満席のときの候補。近い時刻 → 近い日 → ほかの席 → 系列の店舗 → キャンセル待ち の順に表示する */
export function Alternatives({
	alternatives: { times, days, seatTypes, stores, canWait },
	isBusy,
	onPickTime,
	onPickSeat,
	onPickStore,
	onWait,
}: {
	alternatives: GuestAlternatives;
	isBusy: boolean;
	onPickTime: (startMs: number) => void;
	onPickSeat?: (seatTypeId: string) => void;
	onPickStore?: (store: GuestAlternatives["stores"][number]) => void;
	onWait?: () => void;
}) {
	const styles = useThemedStyles(createStyles);
	const { date, clock } = useBookingFormat();
	const group = (key: string, items: React.ReactNode[]) =>
		items.length > 0 ? (
			<View style={styles.group} key={key}>
				<Text style={styles.title}>{i18n.t(`Booking.${key}`)}</Text>
				<View style={styles.row}>{items}</View>
			</View>
		) : null;
	return (
		<View style={styles.groups} testID="booking-alternatives">
			{group(
				"altTimes",
				times.map((slot) => (
					<Chip
						key={slot.startMs}
						label={clock(slot.minute)}
						note={slot.isFew ? i18n.t("Booking.slotFew") : null}
						isNoteStrong
						isDisabled={isBusy}
						onPress={() => onPickTime(slot.startMs)}
					/>
				)),
			)}
			{group(
				"altDays",
				days.map((day) => (
					<Chip
						key={day.startMs}
						label={`${date(day.date)} ${clock(day.minute)}`}
						isDisabled={isBusy}
						onPress={() => onPickTime(day.startMs)}
					/>
				)),
			)}
			{onPickSeat &&
				group(
					"altSeats",
					seatTypes.map((seat) => (
						<Chip key={seat.id} label={seat.name} isDisabled={isBusy} onPress={() => onPickSeat(seat.id)} />
					)),
				)}
			{onPickStore &&
				group(
					"altStores",
					stores.map((store) => (
						<Chip
							key={store.key}
							label={`${store.name} ${clock(store.minute)}`}
							isDisabled={isBusy}
							onPress={() => onPickStore(store)}
						/>
					)),
				)}
			{canWait && onWait ? (
				<SecondaryButton label={i18n.t("Booking.waitOpen")} onPress={onWait} testID="booking-wait-open" />
			) : null}
		</View>
	);
}

const createStyles = (c: Palette) =>
	StyleSheet.create({
		groups: { gap: 20 },
		group: { gap: 10 },
		title: { fontSize: 13, lineHeight: 18, fontWeight: "700", color: c.textSecondary },
		row: { flexDirection: "row", flexWrap: "wrap", gap: 10 },
	});
