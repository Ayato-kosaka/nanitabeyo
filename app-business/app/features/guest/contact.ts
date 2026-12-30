import { DIAL_CODES, type DialRegion } from "@shared/domain/guestBooking";
import {
	checkContact as checkContactOf,
	checkPerson as checkPersonOf,
	emptyContact as blankContact,
	type Contact,
	type Person,
} from "@shared/domain/guestContact";
import type { GuestQuestion } from "@shared/contracts/guestBooking";

export { hasErrors, toContactBody, toPersonBody } from "@shared/domain/guestContact";
export type { Answer, Contact, ContactErrors } from "@shared/domain/guestContact";

/** 店舗ページのお客様はログインしないため、メールアドレスを必須とする */
const needsEmail = true;
export const checkPerson = (person: Person) => checkPersonOf(person, needsEmail);
export const checkContact = (contact: Contact, questions: readonly GuestQuestion[], needsAgreement: boolean) =>
	checkContactOf(contact, questions, { needsAgreement, needsEmail });

/** 端末の地域（"en-AU" → AU）。分からなければ、日本で使う端末とみなす */
function regionOf(tags: readonly string[]): DialRegion {
	for (const tag of tags) {
		const region = /-([A-Z]{2})$/.exec(tag)?.[1];
		const found = DIAL_CODES.find((item) => item.region === region);
		if (found) return found.region;
	}
	return "JP";
}
export const emptyContact = (): Contact => blankContact({ region: regionOf(globalThis.navigator?.languages ?? []) });
