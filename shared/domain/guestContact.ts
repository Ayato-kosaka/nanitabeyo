/**
 * #2194 予約の «連絡先» の画面で打つもの。一般向けアプリとブラウザの予約ページが、同じ検査と同じ送り方をする。
 *
 * 【設計】間違いは文ではなく «文の名前» で返す。文は画面が言語ごとに持つ。
 */
import type { GuestConfirmInput, GuestQuestion } from "../contracts/guestBooking";
import {
	isEmailLike,
	OCCASIONS,
	toAllergyList,
	toPhoneE164,
	type Allergen,
	type DialRegion,
	type Occasion,
} from "./guestBooking";

export type Answer = string | boolean | string[];
export type Person = { name: string; region: DialRegion; phone: string; email: string };
/** 日時を選び直しに戻っても消さない */
export type Contact = Person & {
	allergens: Allergen[];
	allergyOther: string;
	occasion: Occasion | null;
	request: string;
	answers: Record<string, Answer>;
	hasAgreed: boolean;
	/** お知らせ（新しいメニューや催しのご案内）の受信の同意。任意で、初期値は未同意 */
	marketingOptIn: boolean;
};
export const emptyContact = (person: Partial<Person> = {}): Contact => ({
	name: "",
	region: "JP",
	phone: "",
	email: "",
	...person,
	allergens: [],
	allergyOther: "",
	occasion: null,
	request: "",
	answers: {},
	hasAgreed: false,
	marketingOptIn: false,
});

export type ContactErrors = {
	name?: "nameMissing";
	phone?: "contactMissing" | "phoneWrong";
	email?: "emailMissing" | "emailWrong";
	agree?: "agreeMissing";
	answers?: Record<string, "answerMissing">;
};
/**
 * 名前と連絡先。予約とキャンセル待ちで同じ。
 *
 * #2267 【設計】通知の手段は、メールと、アプリにログインしている利用者へのアプリ内通知の 2 つである。
 * ログインしていないお客様（needsEmail）には、メールアドレスが無いと何も届かないため、必須とする。
 * ログインしている利用者は、電話かメールのどちらかでよい。
 */
export function checkPerson({ name, region, phone, email }: Person, needsEmail: boolean): ContactErrors {
	const errors: ContactErrors = {};
	if (name.trim() === "") errors.name = "nameMissing";
	const hasPhone = phone.trim() !== "";
	const hasEmail = email.trim() !== "";
	if (hasPhone && !toPhoneE164(region, phone)) errors.phone = "phoneWrong";
	if (hasEmail && !isEmailLike(email)) errors.email = "emailWrong";
	if (!hasEmail && needsEmail) errors.email = "emailMissing";
	else if (!hasEmail && !hasPhone) errors.phone = "contactMissing";
	return errors;
}

const isAnswered = (answer: Answer | undefined): boolean =>
	typeof answer === "string" ? answer.trim() !== "" : typeof answer === "boolean" || (answer?.length ?? 0) > 0;
export function checkContact(
	contact: Contact,
	questions: readonly GuestQuestion[],
	{ needsAgreement, needsEmail }: { needsAgreement: boolean; needsEmail: boolean },
): ContactErrors {
	const errors = checkPerson(contact, needsEmail);
	// 答えの形は選ぶ部品が決めるので、ここで見るのは «答えていない必須» だけ。最後の検査は API がする
	const missing = questions.filter(({ id, isRequired }) => isRequired && !isAnswered(contact.answers[id]));
	if (missing.length > 0) errors.answers = Object.fromEntries(missing.map(({ id }) => [id, "answerMissing"]));
	if (needsAgreement && !contact.hasAgreed) errors.agree = "agreeMissing";
	return errors;
}
export const hasErrors = (errors: ContactErrors): boolean => Object.keys(errors).length > 0;

export const toPersonBody = ({ name, region, phone, email }: Person, language: string) => ({
	name: name.trim(),
	phoneE164: toPhoneE164(region, phone),
	email: email.trim() || null,
	language,
});
export function toContactBody(contact: Contact, language: string): GuestConfirmInput {
	const { allergens, allergyOther, occasion, request, answers, marketingOptIn } = contact;
	return {
		...toPersonBody(contact, language),
		request: request.trim() || null,
		allergies: toAllergyList(allergens, allergyOther),
		occasion: occasion ? OCCASIONS[occasion] : null,
		answers: Object.fromEntries(Object.entries(answers).filter(([, answer]) => isAnswered(answer))),
		marketingOptIn,
	};
}
