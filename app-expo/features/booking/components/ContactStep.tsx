import type { GuestBookingPage, GuestHold } from "@shared/contracts/guestBooking";
import type { Contact, ContactErrors } from "@shared/domain/guestContact";
import { router } from "expo-router";
import { CalendarX, ChevronDown, ChevronUp } from "lucide-react-native";
import React, { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import type { Palette } from "@/constants/Palette";
import { useAppTheme, useThemedStyles } from "@/contexts/ThemeProvider";
import { Agreement, PersonFields, Questions, WishFields, type Focus } from "@/features/booking/components/ContactForm";
import { Block } from "@/features/booking/components/parts";
import { useBookingFormat } from "@/features/booking/lib/format";
import { useLocale } from "@/hooks/useLocale";
import i18n from "@/lib/i18n";

const SUBMIT = { card_guarantee: "submitCard", deposit: "submitPay", prepay: "submitPay" } as const;
export const needsAgreement = ({ terms }: GuestHold): boolean => terms !== null && terms.kind !== "none";
export const submitLabelOf = ({ terms, confirmMode }: GuestHold): string =>
	i18n.t(
		`Booking.${terms && terms.kind !== "none" ? SUBMIT[terms.kind] : confirmMode === "request" ? "submitRequest" : "submitBook"}`,
	);

/** 連絡先・店舗からの質問・要望・キャンセルポリシー。入力はここだけで、選ぶものは前の画面で終えている */
export function ContactStep({
	page,
	hold,
	contact,
	errors,
	onChange,
	focus,
}: {
	page: GuestBookingPage;
	hold: GuestHold;
	contact: Contact;
	errors: ContactErrors;
	onChange: (patch: Partial<Contact>) => void;
	focus: Focus;
}) {
	const styles = useThemedStyles(createStyles);
	const { moment } = useBookingFormat();
	// いつまで自分で変えられるかを、«何日前» ではなく日付で書く
	const deadlineMs = hold.startMs - page.changeDeadlineMinutes * 60_000;
	return (
		<>
			<View style={styles.person}>
				<PersonFields person={contact} errors={errors} onChange={onChange} focus={focus} />
			</View>
			<Questions page={page} contact={contact} errors={errors} onChange={onChange} focus={focus} />
			<WishFields page={page} contact={contact} onChange={onChange} focus={focus} />
			<Block icon={CalendarX} title={i18n.t("Booking.policyTitle")}>
				<Text style={styles.text}>
					{deadlineMs > Date.now()
						? i18n.t("Booking.policySelfApp", { deadline: moment(deadlineMs, page.timeZone) })
						: i18n.t("Booking.policyNone")}
				</Text>
				{hold.terms?.lines.map((line) => (
					<Text key={line} style={styles.text}>
						{line}
					</Text>
				))}
				{page.cancelPolicyText ? (
					<PolicyText text={page.cancelPolicyText} isRequiredReading={needsAgreement(hold)} />
				) : null}
			</Block>
			{needsAgreement(hold) ? (
				<Agreement
					isChecked={contact.hasAgreed}
					error={errors.agree}
					onChange={(hasAgreed) => onChange({ hasAgreed })}
					onLayout={focus.recordY("agree")}
				/>
			) : null}
			<LegalLine />
		</>
	);
}

/** 店舗の規定の全文。同意が必要な予約では常に表示し、それ以外は押すと開く */
function PolicyText({ text, isRequiredReading }: { text: string; isRequiredReading: boolean }) {
	const styles = useThemedStyles(createStyles);
	const { colors } = useAppTheme();
	const [isOpen, setIsOpen] = useState(false);
	if (isRequiredReading) return <Text style={styles.text}>{text}</Text>;
	const Chevron = isOpen ? ChevronUp : ChevronDown;
	return (
		<View>
			<Pressable
				onPress={() => setIsOpen((before) => !before)}
				accessibilityRole="button"
				aria-expanded={isOpen}
				style={styles.policyToggle}
				testID="booking-policy">
				<Text style={styles.policyLabel}>{i18n.t("Booking.policyText")}</Text>
				<Chevron size={16} color={colors.textSecondary} />
			</Pressable>
			{isOpen ? <Text style={styles.text}>{text}</Text> : null}
		</View>
	);
}

function LegalLine() {
	const styles = useThemedStyles(createStyles);
	const { locale } = useLocale();
	const link = (doc: "terms" | "privacy") => (
		<Text
			key={doc}
			style={styles.link}
			accessibilityRole="link"
			onPress={() => router.push({ pathname: "/[locale]/legal/[doc]", params: { locale, doc } })}>
			{i18n.t(`Booking.${doc}`)}
		</Text>
	);
	return (
		<Text style={styles.legal}>
			{/* 語順は言語で変わるので、訳文の中の差し込み位置へリンクを入れる */}
			{i18n
				.t("Booking.legal", { terms: "[terms]", privacy: "[privacy]" })
				.split(/(\[terms\]|\[privacy\])/)
				.map((part) => (part === "[terms]" ? link("terms") : part === "[privacy]" ? link("privacy") : part))}
		</Text>
	);
}

const createStyles = (c: Palette) =>
	StyleSheet.create({
		person: { gap: 20 },
		text: { fontSize: 14, lineHeight: 21, color: c.textSecondaryStrong },
		policyToggle: { flexDirection: "row", alignItems: "center", gap: 4, minHeight: 44, marginVertical: -11 },
		policyLabel: { fontSize: 14, lineHeight: 21, color: c.textSecondaryStrong, textDecorationLine: "underline" },
		legal: { fontSize: 13, lineHeight: 20, color: c.textSecondary },
		link: { color: c.textPrimaryAlt, textDecorationLine: "underline" },
	});
