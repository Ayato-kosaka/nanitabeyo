import type { Contact, ContactErrors } from "@shared/domain/guestContact";
import { Clock, User } from "lucide-react-native";
import React from "react";
import { StyleSheet, Text, View } from "react-native";
import type { Palette } from "@/constants/Palette";
import { useThemedStyles } from "@/contexts/ThemeProvider";
import { ChipRow } from "@/features/booking/components/ChipRow";
import { PersonFields, type Focus } from "@/features/booking/components/ContactForm";
import { Block } from "@/features/booking/components/parts";
import { useBookingFormat } from "@/features/booking/lib/format";
import type { WaitRange } from "@/features/booking/lib/waitRange";
import i18n from "@/lib/i18n";

/** 満席の日のキャンセル待ち。入力は、来店できる時間帯と連絡先だけ */
export function WaitStep({
	date,
	partySize,
	range,
	onRange,
	contact,
	errors,
	onChange,
	focus,
}: {
	date: string;
	partySize: number;
	range: WaitRange;
	onRange: (next: { from: number; to: number }) => void;
	contact: Contact;
	errors: ContactErrors;
	onChange: (patch: Partial<Contact>) => void;
	focus: Focus;
}) {
	const styles = useThemedStyles(createStyles);
	const format = useBookingFormat();
	const { options, from, to } = range;
	const picker = (label: string, value: number, low: number, high: number, onPick: (minute: number) => void) => (
		<View style={styles.range}>
			<Text style={styles.label}>{label}</Text>
			<ChipRow
				label={label}
				options={options
					.filter((minute) => minute >= low && minute <= high)
					.map((minute) => ({ value: minute, label: format.clock(minute) }))}
				value={value}
				onChange={onPick}
			/>
		</View>
	);
	return (
		<>
			<Text style={styles.lead}>{i18n.t("Booking.waitLead", { date: format.date(date), n: partySize })}</Text>
			<Block icon={Clock} title={i18n.t("Booking.waitRangeTitle")}>
				{picker(i18n.t("Booking.waitEarliest"), from, options[0]!, to, (next) => onRange({ from: next, to }))}
				{picker(i18n.t("Booking.waitLatest"), to, from, options[options.length - 1]!, (next) =>
					onRange({ from, to: next }),
				)}
			</Block>
			<Block icon={User} title={i18n.t("Booking.contactTitle")}>
				<PersonFields person={contact} errors={errors} onChange={onChange} focus={focus} />
			</Block>
		</>
	);
}

const createStyles = (c: Palette) =>
	StyleSheet.create({
		lead: { fontSize: 15, lineHeight: 23, color: c.textPrimaryAlt },
		range: { gap: 4 },
		label: { fontSize: 13, color: c.textSecondary },
	});
