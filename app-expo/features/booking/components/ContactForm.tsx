import type { GuestBookingPage, GuestQuestion } from "@shared/contracts/guestBooking";
import { ALLERGEN_KEYS, DIAL_CODES, OCCASION_KEYS } from "@shared/domain/guestBooking";
import type { Answer, Contact, ContactErrors, Person } from "@shared/domain/guestContact";
import { Check, ChevronDown, ChevronUp, CircleHelp, MessageSquareText } from "lucide-react-native";
import React, { useState, type ReactNode } from "react";
import { Pressable, StyleSheet, Text, View, type LayoutChangeEvent } from "react-native";
import { FixedColors, type Palette } from "@/constants/Palette";
import { useAppTheme, useThemedStyles } from "@/contexts/ThemeProvider";
import { Block, Chip, Field, Input } from "@/features/booking/components/parts";
import { useHaptics } from "@/hooks/useHaptics";
import i18n from "@/lib/i18n";

/** 直す所まで送るための控え（KeyboardAwareForm が渡す） */
export type Focus = {
	recordY: (key: FieldKey) => (event: LayoutChangeEvent) => void;
	onFocusFactory: (key: FieldKey) => () => void;
};
export const CONTACT_FIELDS = ["name", "phone", "email", "questions", "request", "agree", "coupon"] as const;
type FieldKey = (typeof CONTACT_FIELDS)[number];
/** 直す所のうち、いちばん上 */
export const firstError = (errors: ContactErrors) =>
	errors.name
		? "name"
		: errors.phone
			? "phone"
			: errors.email
				? "email"
				: errors.answers
					? "questions"
					: errors.agree
						? "agree"
						: null;
const errorText = (key: string | undefined) => (key ? i18n.t(`Booking.${key}`) : null);

/** 名前・電話・メール。端末の自動入力が効くように、種類を正しく付ける */
export function PersonFields<P extends Person>({
	person,
	errors,
	onChange,
	focus,
}: {
	person: P;
	errors: ContactErrors;
	onChange: (patch: Partial<Person>) => void;
	focus: Focus;
}) {
	const styles = useThemedStyles(createStyles);
	const [isPickingRegion, setIsPickingRegion] = useState(false);
	const dial = DIAL_CODES.find(({ region }) => region === person.region) ?? DIAL_CODES[0];
	return (
		<>
			<Field
				label={i18n.t("Booking.name")}
				requirement="required"
				error={errorText(errors.name)}
				onLayout={focus.recordY("name")}>
				<Input
					value={person.name}
					onChangeText={(name) => onChange({ name })}
					onFocus={focus.onFocusFactory("name")}
					hasError={Boolean(errors.name)}
					accessibilityLabel={i18n.t("Booking.name")}
					autoComplete="name"
					textContentType="name"
					maxLength={100}
					returnKeyType="next"
					testID="booking-name"
				/>
			</Field>
			<Field
				label={i18n.t("Booking.phone")}
				requirement="either"
				error={errorText(errors.phone)}
				onLayout={focus.recordY("phone")}>
				<View style={styles.phone}>
					<Chip
						label={`+${dial.code}`}
						accessibilityLabel={`${i18n.t("Booking.dialCode")} +${dial.code} ${dial.region}`}
						onPress={() => setIsPickingRegion((isOpen) => !isOpen)}
						style={styles.dial}
						testID="booking-dial"
					/>
					<Input
						value={person.phone}
						onChangeText={(phone) => onChange({ phone })}
						onFocus={focus.onFocusFactory("phone")}
						hasError={Boolean(errors.phone)}
						accessibilityLabel={i18n.t("Booking.phone")}
						keyboardType="phone-pad"
						autoComplete="tel"
						textContentType="telephoneNumber"
						maxLength={20}
						style={styles.phoneInput}
						testID="booking-phone"
					/>
				</View>
				{isPickingRegion ? (
					<View style={styles.chips} accessibilityRole="radiogroup" accessibilityLabel={i18n.t("Booking.dialCode")}>
						{DIAL_CODES.map(({ region, code }) => (
							<Chip
								key={region}
								role="radio"
								label={`${region} +${code}`}
								isSelected={region === person.region}
								onPress={() => {
									onChange({ region });
									setIsPickingRegion(false);
								}}
							/>
						))}
					</View>
				) : null}
			</Field>
			<Field
				label={i18n.t("Booking.email")}
				requirement="either"
				error={errorText(errors.email)}
				hint={i18n.t("Booking.contactEither")}
				onLayout={focus.recordY("email")}>
				<Input
					value={person.email}
					onChangeText={(email) => onChange({ email })}
					onFocus={focus.onFocusFactory("email")}
					hasError={Boolean(errors.email)}
					accessibilityLabel={i18n.t("Booking.email")}
					keyboardType="email-address"
					autoComplete="email"
					textContentType="emailAddress"
					autoCapitalize="none"
					autoCorrect={false}
					maxLength={254}
					testID="booking-email"
				/>
			</Field>
		</>
	);
}

/** 店舗が決めた質問。必須の回答があるため、常に表示する */
export function Questions({
	page,
	contact,
	errors,
	onChange,
	focus,
}: {
	page: GuestBookingPage;
	contact: Contact;
	errors: ContactErrors;
	onChange: (patch: Partial<Contact>) => void;
	focus: Focus;
}) {
	if (page.questions.length === 0) return null;
	return (
		<Block icon={CircleHelp} title={i18n.t("Booking.questions")} onLayout={focus.recordY("questions")}>
			{page.questions.map((question) => (
				<Question
					key={question.id}
					question={question}
					answer={contact.answers[question.id]}
					error={errorText(errors.answers?.[question.id])}
					onAnswer={(answer) => onChange({ answers: { ...contact.answers, [question.id]: answer } })}
				/>
			))}
		</Block>
	);
}

/**
 * アレルギー・利用目的・要望。すべて任意。
 *
 * #2236 【設計】大半の利用者は入力しないため、閉じた 1 行で始め、押すとその場で開く。
 * 入力済みの内容がある場合は、開いた状態で始める。
 */
export function WishFields({
	page,
	contact,
	onChange,
	focus,
}: {
	page: GuestBookingPage;
	contact: Contact;
	onChange: (patch: Partial<Contact>) => void;
	focus: Focus;
}) {
	const styles = useThemedStyles(createStyles);
	const { colors } = useAppTheme();
	const [isOpen, setIsOpen] = useState(
		contact.allergens.length > 0 || Boolean(contact.allergyOther || contact.occasion || contact.request),
	);
	const Chevron = isOpen ? ChevronUp : ChevronDown;
	const toggle = <T,>(list: readonly T[], item: T) =>
		list.includes(item) ? list.filter((other) => other !== item) : [...list, item];
	return (
		<View style={styles.wishes}>
			<Pressable
				onPress={() => setIsOpen((before) => !before)}
				accessibilityRole="button"
				accessibilityLabel={i18n.t("Booking.wishes")}
				aria-expanded={isOpen}
				style={styles.wishToggle}
				testID="booking-wishes">
				<MessageSquareText size={20} color={colors.brand} />
				<Text style={styles.wishTitle}>{i18n.t("Booking.wishes")}</Text>
				<Text style={styles.optional}>{i18n.t("Booking.optional")}</Text>
				<Chevron size={18} color={colors.textSecondary} />
			</Pressable>
			{isOpen ? (
				<>
					<Field label={i18n.t("Booking.allergies")} hint={i18n.t("Booking.allergyNote")}>
						<View style={styles.chips}>
							{ALLERGEN_KEYS.map((key) => (
								<Chip
									key={key}
									role="checkbox"
									label={i18n.t(`Booking.wish.${key}`)}
									isSelected={contact.allergens.includes(key)}
									onPress={() => onChange({ allergens: toggle(contact.allergens, key) })}
								/>
							))}
						</View>
						<Input
							value={contact.allergyOther}
							onChangeText={(allergyOther) => onChange({ allergyOther })}
							placeholder={i18n.t("Booking.allergyOther")}
							accessibilityLabel={i18n.t("Booking.allergyOther")}
							maxLength={200}
						/>
					</Field>
					<Field label={i18n.t("Booking.occasion")}>
						<View style={styles.chips}>
							{OCCASION_KEYS.map((key) => (
								<Chip
									key={key}
									role="checkbox"
									label={i18n.t(`Booking.wish.${key}`)}
									isSelected={contact.occasion === key}
									onPress={() => onChange({ occasion: contact.occasion === key ? null : key })}
								/>
							))}
						</View>
					</Field>
					<Field
						label={i18n.t("Booking.request")}
						hint={page.notePrompt ?? i18n.t("Booking.requestHint")}
						onLayout={focus.recordY("request")}>
						<Input
							value={contact.request}
							onChangeText={(request) => onChange({ request })}
							onFocus={focus.onFocusFactory("request")}
							accessibilityLabel={i18n.t("Booking.request")}
							multiline
							maxLength={2000}
							testID="booking-request"
						/>
					</Field>
				</>
			) : null}
		</View>
	);
}

function Question({
	question: { kind, label, options, isRequired },
	answer,
	error,
	onAnswer,
}: {
	question: GuestQuestion;
	answer: Answer | undefined;
	error: string | null;
	onAnswer: (answer: Answer) => void;
}) {
	const styles = useThemedStyles(createStyles);
	const control: Record<GuestQuestion["kind"], () => ReactNode> = {
		text: () => (
			<Input
				value={typeof answer === "string" ? answer : ""}
				onChangeText={onAnswer}
				accessibilityLabel={label}
				multiline
				maxLength={1000}
				hasError={Boolean(error)}
			/>
		),
		yes_no: () =>
			[true, false].map((value) => (
				<Chip
					key={String(value)}
					role="radio"
					label={i18n.t(value ? "Booking.yes" : "Booking.no")}
					isSelected={answer === value}
					onPress={() => onAnswer(value)}
				/>
			)),
		select: () =>
			options.map((option) => (
				<Chip
					key={option.value}
					role="radio"
					label={option.label}
					isSelected={answer === option.value}
					onPress={() => onAnswer(option.value)}
				/>
			)),
		multi_select: () => {
			const chosen = Array.isArray(answer) ? answer : [];
			return options.map((option) => (
				<Chip
					key={option.value}
					role="checkbox"
					label={option.label}
					isSelected={chosen.includes(option.value)}
					onPress={() =>
						onAnswer(
							chosen.includes(option.value)
								? chosen.filter((value) => value !== option.value)
								: [...chosen, option.value],
						)
					}
				/>
			));
		},
	};
	return (
		<Field label={label} requirement={isRequired ? "required" : undefined} error={error}>
			{kind === "text" ? control.text() : <View style={styles.chips}>{control[kind]()}</View>}
		</Field>
	);
}

/** キャンセルポリシーがある予約でだけ表示する、同意のチェック */
export function Agreement({
	isChecked,
	error,
	onChange,
	onLayout,
}: {
	isChecked: boolean;
	error: ContactErrors["agree"];
	onLayout?: (event: LayoutChangeEvent) => void;
	onChange: (isChecked: boolean) => void;
}) {
	const styles = useThemedStyles(createStyles);
	const { selectionChanged } = useHaptics();
	return (
		<View onLayout={onLayout}>
			<Pressable
				onPress={() => {
					selectionChanged();
					onChange(!isChecked);
				}}
				accessibilityRole="checkbox"
				accessibilityState={{ checked: isChecked }}
				accessibilityLabel={i18n.t("Booking.policyAgree")}
				style={styles.agree}
				testID="booking-agree">
				<View style={[styles.box, isChecked && styles.boxOn, Boolean(error) && styles.boxError]}>
					{isChecked ? <Check size={16} color={FixedColors.checkMark} strokeWidth={3} /> : null}
				</View>
				<Text style={styles.agreeText}>{i18n.t("Booking.policyAgree")}</Text>
			</Pressable>
			{error ? (
				<Text style={styles.agreeError} accessibilityRole="alert">
					{errorText(error)}
				</Text>
			) : null}
		</View>
	);
}

const createStyles = (c: Palette) =>
	StyleSheet.create({
		phone: { flexDirection: "row", gap: 8 },
		dial: { minWidth: 76, minHeight: 52, borderWidth: 1, borderRadius: 16, backgroundColor: c.surface },
		phoneInput: { flex: 1, minWidth: 0 },
		chips: { flexDirection: "row", flexWrap: "wrap", gap: 10, paddingVertical: 4 },
		wishes: { gap: 20 },
		wishToggle: { flexDirection: "row", alignItems: "center", gap: 8, minHeight: 44 },
		wishTitle: { flex: 1, fontSize: 16, lineHeight: 22, fontWeight: "700", color: c.textPrimary },
		optional: { fontSize: 13, color: c.textSecondary },
		agree: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 48 },
		agreeText: { flex: 1, fontSize: 15, lineHeight: 22, color: c.textPrimaryAlt },
		agreeError: { fontSize: 13, fontWeight: "600", color: c.dangerEmphasis },
		box: {
			width: 24,
			height: 24,
			borderRadius: 6,
			borderWidth: 1.5,
			borderColor: c.textSecondary,
			alignItems: "center",
			justifyContent: "center",
		},
		boxOn: { borderColor: FixedColors.badgeBackground, backgroundColor: FixedColors.badgeBackground },
		boxError: { borderColor: c.dangerEmphasis },
	});
