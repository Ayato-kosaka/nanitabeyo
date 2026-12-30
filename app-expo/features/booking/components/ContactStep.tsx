import type { PublicCoupon } from "@shared/contracts/coupons";
import type { GuestBookingPage, GuestHold } from "@shared/contracts/guestBooking";
import type { Contact, ContactErrors } from "@shared/domain/guestContact";
import { router } from "expo-router";
import React from "react";
import { StyleSheet, Text } from "react-native";
import type { Palette } from "@/constants/Palette";
import { useThemedStyles } from "@/contexts/ThemeProvider";
import { Agreement, PersonFields, WishFields, type Focus } from "@/features/booking/components/ContactForm";
import { CouponPicker } from "@/features/booking/components/Coupons";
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

/** 連絡先・要望・取消の決まり。最後の 1 押しまで同じ画面で終える */
export function ContactStep({
	page,
	hold,
	contact,
	errors,
	needsEmail,
	onChange,
	coupons,
	couponId,
	onCoupon,
	focus,
}: {
	page: GuestBookingPage;
	hold: GuestHold;
	contact: Contact;
	errors: ContactErrors;
	needsEmail: boolean;
	onChange: (patch: Partial<Contact>) => void;
	/** その来店日に使えるクーポン */
	coupons: readonly PublicCoupon[];
	couponId: string | null;
	onCoupon: (id: string | null) => void;
	focus: Focus;
}) {
	const styles = useThemedStyles(createStyles);
	const { moment } = useBookingFormat();
	// いつまで自分で変えられるかを、«何日前» ではなく日付で書く
	const deadlineMs = hold.startMs - page.changeDeadlineMinutes * 60_000;
	return (
		<>
			<PersonFields {...{ person: contact, errors, onChange, focus, needsEmail }} />
			<CouponPicker coupons={coupons} couponId={couponId} onCoupon={onCoupon} />
			<WishFields page={page} contact={contact} errors={errors} onChange={onChange} focus={focus} />
			<Block title={i18n.t("Booking.policyTitle")}>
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
				{page.cancelPolicyText ? <Text style={styles.text}>{page.cancelPolicyText}</Text> : null}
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
		text: { fontSize: 14, lineHeight: 21, color: c.textSecondaryStrong },
		legal: { fontSize: 13, lineHeight: 20, color: c.textSecondary },
		link: { color: c.textPrimaryAlt, textDecorationLine: "underline" },
	});
