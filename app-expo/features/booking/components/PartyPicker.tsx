import React from "react";
import { StyleSheet, Text, View } from "react-native";
import type { Palette } from "@/constants/Palette";
import { useThemedStyles } from "@/contexts/ThemeProvider";
import { ChipRow } from "@/features/booking/components/ChipRow";
import { Chip } from "@/features/booking/components/parts";
import { useBookingFormat } from "@/features/booking/lib/format";
import i18n from "@/lib/i18n";

type Party = { partySize: number; childCount: number };
const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, index) => from + index);

/** 人数。お子さまの数は、お子さま連れの場合だけ尋ねる（店舗は椅子を用意する） */
export function PartyPicker({
	partySize,
	childCount,
	min,
	max,
	onChange,
}: Party & { min: number; max: number; onChange: (party: Party) => void }) {
	const styles = useThemedStyles(createStyles);
	const format = useBookingFormat();
	return (
		<View style={styles.party}>
			<ChipRow
				label={i18n.t("Booking.party")}
				options={range(min, max).map((count) => ({
					value: count,
					label: format.people(count),
					testID: `booking-party-${count}`,
				}))}
				value={partySize}
				onChange={(count) => onChange({ partySize: count, childCount: Math.min(childCount, count) })}
			/>
			<View style={styles.row}>
				<Chip
					role="checkbox"
					label={i18n.t("Booking.childrenAdd")}
					isSelected={childCount > 0}
					onPress={() => onChange({ partySize, childCount: childCount > 0 ? 0 : 1 })}
					testID="booking-children-add"
				/>
			</View>
			{childCount > 0 ? (
				<View style={styles.children}>
					<Text style={styles.label}>{i18n.t("Booking.children")}</Text>
					<ChipRow
						label={i18n.t("Booking.children")}
						options={range(1, partySize).map((count) => ({
							value: count,
							label: format.people(count),
							testID: `booking-children-${count}`,
						}))}
						value={childCount}
						onChange={(count) => onChange({ partySize, childCount: count })}
					/>
				</View>
			) : null}
			{partySize >= max ? <Text style={styles.note}>{i18n.t("Booking.partyMore", { n: max })}</Text> : null}
		</View>
	);
}

const createStyles = (c: Palette) =>
	StyleSheet.create({
		party: { gap: 8, marginTop: -6 },
		row: { flexDirection: "row" },
		children: { gap: 4, marginTop: 4 },
		label: { fontSize: 13, color: c.textSecondary },
		note: { fontSize: 13, lineHeight: 19, color: c.textSecondary },
	});
