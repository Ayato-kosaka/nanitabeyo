import type { Contact, ContactErrors } from "@shared/domain/guestContact";
import React from "react";
import { StyleSheet, Text, View } from "react-native";
import type { Palette } from "@/constants/Palette";
import { useThemedStyles } from "@/contexts/ThemeProvider";
import { PersonFields, type Focus } from "@/features/booking/components/ContactForm";
import { Block } from "@/features/booking/components/parts";
import { Stepper } from "@/features/booking/components/Stepper";
import { useBookingFormat } from "@/features/booking/lib/format";
import type { WaitRange } from "@/features/booking/lib/waitRange";
import i18n from "@/lib/i18n";

/** 満席の日に «空いたら知らせて» と頼む。聞くのは、来られる時間の幅と連絡先だけ */
export function WaitStep({
	date,
	partySize,
	range,
	onRange,
	contact,
	errors,
	needsEmail,
	onChange,
	focus,
}: {
	date: string;
	partySize: number;
	range: WaitRange;
	onRange: (next: { from: number; to: number }) => void;
	contact: Contact;
	errors: ContactErrors;
	needsEmail: boolean;
	onChange: (patch: Partial<Contact>) => void;
	focus: Focus;
}) {
	const styles = useThemedStyles(createStyles);
	const format = useBookingFormat();
	const { options, from, to } = range;
	const stepper = (label: string, value: number, low: number, high: number, onPick: (minute: number) => void) => {
		const index = options.indexOf(value);
		return (
			<View style={styles.row}>
				<Text style={styles.label}>{label}</Text>
				<Stepper
					label={label}
					text={format.clock(value)}
					canDecrease={index > 0 && options[index - 1]! >= low}
					canIncrease={index < options.length - 1 && options[index + 1]! <= high}
					onStep={(delta) => onPick(options[index + delta]!)}
				/>
			</View>
		);
	};
	return (
		<>
			<Text style={styles.lead}>{i18n.t("Booking.waitLead", { date: format.date(date), n: partySize })}</Text>
			<Block title={i18n.t("Booking.waitRangeTitle")}>
				{stepper(i18n.t("Booking.waitEarliest"), from, options[0]!, to, (next) => onRange({ from: next, to }))}
				{stepper(i18n.t("Booking.waitLatest"), to, from, options[options.length - 1]!, (next) =>
					onRange({ from, to: next }),
				)}
			</Block>
			<PersonFields {...{ person: contact, errors, onChange, focus, needsEmail }} emailHint="emailHintWait" />
		</>
	);
}

const createStyles = (c: Palette) =>
	StyleSheet.create({
		lead: { fontSize: 15, lineHeight: 23, color: c.textPrimaryAlt },
		row: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 8 },
		label: { flexShrink: 1, fontSize: 14, color: c.textSecondaryStrong },
	});
