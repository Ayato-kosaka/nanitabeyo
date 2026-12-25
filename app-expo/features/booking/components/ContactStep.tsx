import type { GuestBookingPage, GuestCourse, GuestHold } from "@shared/contracts/guestBooking";
import type { Contact, ContactErrors } from "@shared/domain/guestContact";
import { router } from "expo-router";
import { CalendarX, ChevronDown, ChevronUp, ReceiptText } from "lucide-react-native";
import React, { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { ProseText } from "@/components/BalancedText";
import type { Palette } from "@/constants/Palette";
import { useAppTheme, useThemedStyles } from "@/contexts/ThemeProvider";
import { Agreement, PersonFields, Questions, WishFields, type Focus } from "@/features/booking/components/ContactForm";
import { Block } from "@/features/booking/components/parts";
import { coursePrice } from "@/features/booking/lib/coursePrice";
import { useBookingFormat } from "@/features/booking/lib/format";
import { localeTextProps } from "@/features/restaurant/lib/writingDirection";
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
	course,
	contact,
	errors,
	onChange,
	focus,
}: {
	page: GuestBookingPage;
	hold: GuestHold;
	/** 選んだコース。席のみの場合は null */
	course: GuestCourse | null;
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
				<ProseText style={styles.text}>
					{deadlineMs > Date.now()
						? i18n.t("Booking.policySelfApp", { deadline: moment(deadlineMs, page.timeZone) })
						: i18n.t("Booking.policyNone")}
				</ProseText>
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
			<OrderSummary course={course} partySize={hold.partySize} />
		</>
	);
}

/** 何を予約するのか。合計額は、確定のボタンの直上に示す（`SubmitNote`） */
function OrderSummary({ course, partySize }: { course: GuestCourse | null; partySize: number }) {
	const styles = useThemedStyles(createStyles);
	const { money } = useBookingFormat();
	const price = course && coursePrice(course, partySize);
	const priceText =
		price &&
		(course.priceUnit === "person"
			? i18n.t("Booking.unitPrice", { price: money(price.unitAmount, price.currency), n: price.quantity })
			: i18n.t("Booking.priceGroup", { price: money(price.unitAmount, price.currency) }));
	return (
		<Block icon={ReceiptText} title={i18n.t("Booking.summaryTitle")} testID="booking-order">
			{course ? (
				<OrderRow label={course.name} value={priceText} />
			) : (
				<Text {...localeTextProps(i18n.locale, styles.text)}>{i18n.t("Booking.seatOnly")}</Text>
			)}
		</Block>
	);
}

function OrderRow({ label, value, isTotal }: { label: string; value: string | null; isTotal?: boolean }) {
	const styles = useThemedStyles(createStyles);
	return (
		<View style={styles.orderRow}>
			<Text {...localeTextProps(i18n.locale, styles.orderLabel)}>{label}</Text>
			{value ? <Text style={[styles.orderValue, isTotal && styles.orderTotal]}>{value}</Text> : null}
		</View>
	);
}

/**
 * 確定のボタンの直上に固定する、合計額と規約への同意の文。
 *
 * #2236 【設計】ボタンは画面の下に固定しているため、入力の後ろに置くと、金額と同意の文を見ないまま確定できる。
 */
export function SubmitNote({ course, partySize }: { course: GuestCourse | null; partySize: number }) {
	const { money } = useBookingFormat();
	const price = course && coursePrice(course, partySize);
	return (
		<>
			{price ? (
				<View testID="booking-total">
					<OrderRow
						label={i18n.t("Booking.total")}
						value={i18n.t("Booking.taxIncluded", { price: money(price.total, price.currency) })}
						isTotal
					/>
				</View>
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
		orderRow: { flexDirection: "row", alignItems: "baseline", justifyContent: "space-between", gap: 12 },
		orderLabel: { flexShrink: 1, fontSize: 14, lineHeight: 21, color: c.textSecondaryStrong },
		// 「￥6,000 × 2名」のような式を、途中で改行しない
		orderValue: { flexShrink: 0, fontSize: 14, lineHeight: 21, color: c.textSecondaryStrong },
		orderTotal: { fontSize: 16, lineHeight: 23, fontWeight: "700", color: c.textStrong },
		policyToggle: { flexDirection: "row", alignItems: "center", gap: 4, minHeight: 44, marginVertical: -11 },
		policyLabel: { fontSize: 14, lineHeight: 21, color: c.textSecondaryStrong, textDecorationLine: "underline" },
		legal: { fontSize: 12, lineHeight: 18, color: c.textSecondary },
		link: { color: c.textPrimaryAlt, textDecorationLine: "underline" },
	});
