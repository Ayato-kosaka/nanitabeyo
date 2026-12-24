import { checkAnswers, type GuestConfirmInput, type GuestQuestion } from "@shared/contracts/guestBooking";
import {
	DIAL_CODES,
	isEmailLike,
	OCCASIONS,
	toAllergyList,
	toPhoneE164,
	type Allergen,
	type DialRegion,
	type Occasion,
} from "@shared/domain/guestBooking";
import type { guestMessages } from "./messages";

export type Answer = string | boolean | string[];
/** 連絡先の画面で打ったもの。日時を選び直しに戻っても消さない */
export type Contact = {
	name: string;
	region: DialRegion;
	phone: string;
	email: string;
	allergens: Allergen[];
	allergyOther: string;
	occasion: Occasion | null;
	request: string;
	answers: Record<string, Answer>;
	hasAgreed: boolean;
};

/** 端末の地域（"en-AU" → AU）。分からなければ、日本で使う端末とみなす */
function regionOf(tags: readonly string[]): DialRegion {
	for (const tag of tags) {
		const region = /-([A-Z]{2})$/.exec(tag)?.[1];
		const found = DIAL_CODES.find((item) => item.region === region);
		if (found) return found.region;
	}
	return "JP";
}
export const emptyContact = (): Contact => ({
	name: "",
	region: regionOf(globalThis.navigator?.languages ?? []),
	phone: "",
	email: "",
	allergens: [],
	allergyOther: "",
	occasion: null,
	request: "",
	answers: {},
	hasAgreed: false,
});

type MessageKey = keyof typeof guestMessages.ja;
export type ContactErrors = Partial<Record<"name" | "phone" | "email" | "agree", MessageKey>> & {
	answers?: Record<string, MessageKey>;
};
/** 名前と、電話かメールのどちらか。両方の画面（予約・キャンセル待ち）で同じ */
export function checkPerson({ name, region, phone, email }: Contact): ContactErrors {
	const errors: ContactErrors = {};
	if (name.trim() === "") errors.name = "nameMissing";
	const hasPhone = phone.trim() !== "";
	const hasEmail = email.trim() !== "";
	if (!hasPhone && !hasEmail) errors.phone = "contactMissing";
	else if (hasPhone && !toPhoneE164(region, phone)) errors.phone = "phoneWrong";
	if (hasEmail && !isEmailLike(email)) errors.email = "emailWrong";
	return errors;
}
export function checkContact(
	contact: Contact,
	questions: readonly GuestQuestion[],
	needsAgreement: boolean,
): ContactErrors {
	const errors = checkPerson(contact);
	const problems = checkAnswers(questions, contact.answers);
	if (problems.length > 0) {
		errors.answers = Object.fromEntries(problems.map(({ questionId }) => [questionId, "answerMissing" as const]));
	}
	if (needsAgreement && !contact.hasAgreed) errors.agree = "agreeMissing";
	return errors;
}
export const hasErrors = (errors: ContactErrors) => Object.keys(errors).length > 0;

export const toPersonBody = ({ name, region, phone, email }: Contact, language: string) => ({
	name: name.trim(),
	phoneE164: toPhoneE164(region, phone),
	email: email.trim() || null,
	language,
});
export function toContactBody(contact: Contact, language: string): GuestConfirmInput {
	const { allergens, allergyOther, occasion, request, answers } = contact;
	const answered = Object.entries(answers).filter(([, answer]) =>
		typeof answer === "boolean" ? true : answer.length > 0,
	);
	return {
		...toPersonBody(contact, language),
		request: request.trim() || null,
		allergies: toAllergyList(allergens, allergyOther),
		occasion: occasion ? OCCASIONS[occasion] : null,
		answers: Object.fromEntries(answered),
	};
}
