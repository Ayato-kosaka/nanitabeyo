import type { GuestSlot } from "@shared/contracts/guestBooking";
import { openSlotsByMeal } from "@shared/domain/guestBooking";
import React from "react";
import { StyleSheet, Text, View } from "react-native";
import { SkeletonShimmer } from "@/components/SkeletonShimmer";
import type { Palette } from "@/constants/Palette";
import { useThemedStyles } from "@/contexts/ThemeProvider";
import { Chip } from "@/features/booking/components/parts";
import { useBookingFormat } from "@/features/booking/lib/format";
import { useContentWidth } from "@/hooks/useContentWidth";
import i18n from "@/lib/i18n";

type Pick = { startMs: number; isShortStay: boolean };
/** その時刻に押せるもの。短い時間なら入れる時刻も、断らずに «◯分まで» と添えて出す */
export const isOpenSlot = (slot: GuestSlot): boolean => slot.isAvailable || slot.shortStay !== null;
export const hasOpenSlot = (slots: readonly GuestSlot[]): boolean => slots.some(isOpenSlot);
/** 時刻に添える 1 語。滞在の長さが変わることは、押す前に伝える */
export const slotNote = (slot: GuestSlot): string | null =>
	!slot.isAvailable && slot.shortStay
		? i18n.t("Booking.slotShort", { n: slot.shortStay.durationMinutes })
		: slot.isFew
			? i18n.t("Booking.slotFew")
			: null;

const COLUMNS = 4;
const GAP = 8;
/** BookingFrame の本文の幅（左右の余白 16 を含む）の上限 */
const MAX_WIDTH = 640;

/** 4 列の 1 つ分の幅。最後の行の列数が変わっても、どのチップも同じ幅にする */
function useSlotWidth(): number {
	const width = Math.min(useContentWidth(), MAX_WIDTH);
	return (width - 32 - GAP * (COLUMNS - 1)) / COLUMNS;
}

/** 選べる時刻だけを並べる。満席の時刻は並べない */
export function TimeGrid({
	slots,
	chosenMs,
	isBusy,
	onPick,
}: {
	slots: readonly GuestSlot[];
	chosenMs?: number | null;
	isBusy: boolean;
	onPick: (pick: Pick) => void;
}) {
	const styles = useThemedStyles(createStyles);
	const slotStyle = [styles.slot, { width: useSlotWidth() }];
	const { clock } = useBookingFormat();
	const meals = openSlotsByMeal(
		slots.map((slot) => ({
			...slot,
			isAvailable: isOpenSlot(slot),
			isShortStay: !slot.isAvailable,
			note: slotNote(slot),
		})),
	);
	return (
		<View style={styles.meals}>
			{meals.map(({ meal, slots: open }) => (
				<View key={meal} style={styles.meal}>
					<Text style={styles.mealTitle}>{i18n.t(`Booking.${meal}`)}</Text>
					<View style={styles.grid}>
						{open.map((slot) => (
							<Chip
								key={slot.startMs}
								label={clock(slot.minute)}
								note={slot.note}
								isNoteStrong={slot.isFew && !slot.isShortStay}
								isSelected={slot.startMs === chosenMs}
								isDisabled={isBusy}
								role={chosenMs === undefined ? "button" : "radio"}
								onPress={() => onPick({ startMs: slot.startMs, isShortStay: slot.isShortStay })}
								style={slotStyle}
								testID={`booking-slot-${slot.minute}`}
							/>
						))}
					</View>
				</View>
			))}
		</View>
	);
}

export function TimeGridSkeleton() {
	const styles = useThemedStyles(createStyles);
	const width = useSlotWidth();
	return (
		<View style={styles.grid} accessibilityLabel={i18n.t("Booking.loading")} testID="booking-slots-loading">
			{Array.from({ length: 8 }, (_, index) => (
				<SkeletonShimmer key={index} width={width} height={48} borderRadius={24} />
			))}
		</View>
	);
}

const createStyles = (c: Palette) =>
	StyleSheet.create({
		meals: { gap: 20 },
		meal: { gap: 10 },
		mealTitle: { fontSize: 13, lineHeight: 18, fontWeight: "700", color: c.textSecondary },
		grid: { flexDirection: "row", flexWrap: "wrap", gap: GAP },
		slot: { minHeight: 48, paddingHorizontal: 4 },
	});
