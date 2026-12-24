import React from "react";
import { StyleSheet, Text, View } from "react-native";
import type { Palette } from "@/constants/Palette";
import { useThemedStyles } from "@/contexts/ThemeProvider";
import { Chip } from "@/features/booking/components/parts";
import { Stepper } from "@/features/booking/components/Stepper";
import { useBookingFormat } from "@/features/booking/lib/format";
import i18n from "@/lib/i18n";

type Party = { partySize: number; childCount: number };

/** 人数。お子さまの数は «いる» と言った人にだけ聞く（店は椅子を用意する） */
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
			<View style={styles.row}>
				<Stepper
					label={i18n.t("Booking.party")}
					text={format.people(partySize)}
					canDecrease={partySize > min}
					canIncrease={partySize < max}
					onStep={(delta) =>
						onChange({ partySize: partySize + delta, childCount: Math.min(childCount, partySize + delta) })
					}
					testID="booking-party"
				/>
				{childCount === 0 ? (
					<Chip
						label={i18n.t("Booking.childrenAdd")}
						onPress={() => onChange({ partySize, childCount: 1 })}
						style={styles.add}
						testID="booking-children-add"
					/>
				) : null}
			</View>
			{childCount > 0 ? (
				<View style={styles.row}>
					<Text style={styles.label}>{i18n.t("Booking.children")}</Text>
					<Stepper
						label={i18n.t("Booking.children")}
						text={format.people(childCount)}
						canDecrease
						canIncrease={childCount < partySize}
						onStep={(delta) => onChange({ partySize, childCount: childCount + delta })}
						testID="booking-children"
					/>
				</View>
			) : null}
			{partySize >= max ? <Text style={styles.note}>{i18n.t("Booking.partyMore", { n: max })}</Text> : null}
		</View>
	);
}

const createStyles = (c: Palette) =>
	StyleSheet.create({
		party: { gap: 10 },
		row: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 10 },
		add: { minHeight: 48 },
		label: { fontSize: 14, color: c.textSecondary },
		note: { fontSize: 13, lineHeight: 19, color: c.textSecondary },
	});
