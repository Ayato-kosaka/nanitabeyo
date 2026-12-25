import { Check, Users } from "lucide-react-native";
import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import type { Palette } from "@/constants/Palette";
import { useAppTheme, useThemedStyles } from "@/contexts/ThemeProvider";
import { ChipRow } from "@/features/booking/components/ChipRow";
import { Block } from "@/features/booking/components/parts";
import { useBookingFormat } from "@/features/booking/lib/format";
import { useHaptics } from "@/hooks/useHaptics";
import i18n from "@/lib/i18n";

type Party = { partySize: number; childCount: number };
const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, index) => from + index);

/** 人数のまとまり。お子さまの数は、見出しの右の「お子さま連れ」を選んだ場合だけ尋ねる（店舗は椅子を用意する） */
export function PartyPicker({
	partySize,
	childCount,
	min,
	max,
	onChange,
}: Party & { min: number; max: number; onChange: (party: Party) => void }) {
	const styles = useThemedStyles(createStyles);
	const { colors } = useAppTheme();
	const format = useBookingFormat();
	const { selectionChanged } = useHaptics();
	const hasChildren = childCount > 0;
	return (
		<Block
			icon={Users}
			title={i18n.t("Booking.party")}
			aside={
				<Pressable
					onPress={() => {
						selectionChanged();
						onChange({ partySize, childCount: hasChildren ? 0 : 1 });
					}}
					accessibilityRole="checkbox"
					aria-checked={hasChildren}
					accessibilityLabel={i18n.t("Booking.childrenAdd")}
					style={styles.toggle}
					testID="booking-children-add">
					<View style={[styles.box, hasChildren && styles.boxOn]}>
						{hasChildren ? <Check size={12} color={colors.surface} strokeWidth={3} /> : null}
					</View>
					<Text style={styles.toggleText}>{i18n.t("Booking.childrenAdd")}</Text>
				</Pressable>
			}>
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
				{hasChildren ? (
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
		</Block>
	);
}

const createStyles = (c: Palette) =>
	StyleSheet.create({
		party: { gap: 8, marginTop: -6 },
		// 見出しの行（高さ 22）を変えずに、押せる高さを 44 にする
		toggle: { flexDirection: "row", alignItems: "center", gap: 6, minHeight: 44, marginVertical: -11 },
		toggleText: { fontSize: 13, lineHeight: 18, fontWeight: "600", color: c.textPrimaryAlt },
		box: {
			width: 18,
			height: 18,
			borderRadius: 4,
			borderWidth: 1.5,
			borderColor: c.textSecondary,
			alignItems: "center",
			justifyContent: "center",
		},
		boxOn: { borderColor: c.borderContrast, backgroundColor: c.borderContrast },
		children: { gap: 4, marginTop: 4 },
		label: { fontSize: 13, color: c.textSecondary },
		note: { fontSize: 13, lineHeight: 19, color: c.textSecondary },
	});
