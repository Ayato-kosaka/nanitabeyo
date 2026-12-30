import assert from "node:assert/strict";
import { test } from "node:test";
import type { GuestQuestion } from "../../contracts/guestBooking";
import { checkContact, checkPerson, emptyContact, hasErrors, toContactBody } from "../guestContact";

const person = { name: "見本 花子", region: "JP", phone: "090-0000-0000", email: "" } as const;
const question = (over: Partial<GuestQuestion>): GuestQuestion => ({
	id: "q1",
	kind: "yes_no",
	label: "ベビーカーで来ますか",
	options: [],
	isRequired: true,
	...over,
});

test("名前と、電話かメールのどちらかがあれば通る", () => {
	assert.equal(hasErrors(checkPerson(person)), false);
	assert.equal(hasErrors(checkPerson({ ...person, phone: "", email: "a@example.com" })), false);
	assert.deepEqual(checkPerson({ ...person, name: " ", phone: "" }), { name: "nameMissing", phone: "contactMissing" });
	assert.deepEqual(checkPerson({ ...person, phone: "090-0000", email: "a@" }), {
		phone: "phoneWrong",
		email: "emailWrong",
	});
});

test("必須の質問は «いいえ» も答えに数える。任意の質問は空でよい", () => {
	const contact = emptyContact(person);
	assert.deepEqual(checkContact(contact, [question({}), question({ id: "q2", isRequired: false })], false), {
		answers: { q1: "answerMissing" },
	});
	assert.deepEqual(checkContact({ ...contact, answers: { q1: false } }, [question({})], false), {});
	assert.deepEqual(checkContact({ ...contact, answers: { q1: [] } }, [question({ kind: "multi_select" })], false), {
		answers: { q1: "answerMissing" },
	});
});

test("決まりへの同意は、決まりがある予約でだけ求める", () => {
	assert.deepEqual(checkContact(emptyContact(person), [], true), { agree: "agreeMissing" });
	assert.deepEqual(checkContact({ ...emptyContact(person), hasAgreed: true }, [], true), {});
});

test("送る形: 電話は E.164、空の欄は null、答えていない質問は送らない", () => {
	const body = toContactBody(
		{ ...emptyContact(person), allergens: ["egg"], occasion: "birthday", request: " ", answers: { q1: "", q2: false } },
		"ko",
	);
	assert.deepEqual(body, {
		name: "見本 花子",
		phoneE164: "+819000000000",
		email: null,
		language: "ko",
		request: null,
		allergies: ["卵"],
		occasion: "誕生日",
		answers: { q2: false },
		marketingOptIn: false,
	});
	assert.equal(toContactBody({ ...emptyContact(person), marketingOptIn: true }, "ja").marketingOptIn, true);
});
