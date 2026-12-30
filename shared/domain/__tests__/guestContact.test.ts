import assert from "node:assert/strict";
import { test } from "node:test";
import type { GuestQuestion } from "../../contracts/guestBooking";
import { checkContact, checkPerson, emptyContact, hasErrors, toContactBody } from "../guestContact";

const person = { name: "見本 花子", region: "JP", phone: "090-0000-0000", email: "" } as const;
const isFree = { needsAgreement: false, needsEmail: false };
const needsAgreement = { needsAgreement: true, needsEmail: false };
const question = (over: Partial<GuestQuestion>): GuestQuestion => ({
	id: "q1",
	kind: "yes_no",
	label: "ベビーカーで来ますか",
	options: [],
	isRequired: true,
	...over,
});

test("ログインしている利用者: 名前と、電話かメールのどちらかがあれば通る", () => {
	const check = (over: object) => checkPerson({ ...person, ...over }, false);
	assert.equal(hasErrors(check({})), false);
	assert.equal(hasErrors(check({ phone: "", email: "a@example.com" })), false);
	assert.deepEqual(check({ name: " ", phone: "" }), { name: "nameMissing", phone: "contactMissing" });
	assert.deepEqual(check({ phone: "090-0000", email: "a@" }), { phone: "phoneWrong", email: "emailWrong" });
});

test("#2267 ログインしていないお客様: メールアドレスが必須。電話番号は任意で、桁数だけを検査する", () => {
	const check = (over: object) => checkPerson({ ...person, ...over }, true);
	assert.deepEqual(check({}), { email: "emailMissing" });
	assert.deepEqual(check({ phone: "", email: " " }), { email: "emailMissing" });
	assert.deepEqual(check({ email: "a@" }), { email: "emailWrong" });
	assert.deepEqual(check({ phone: "", email: "a@example.com" }), {});
	assert.deepEqual(check({ phone: "090-0000", email: "a@example.com" }), { phone: "phoneWrong" });
	assert.deepEqual(checkContact(emptyContact(person), [], { needsAgreement: false, needsEmail: true }), {
		email: "emailMissing",
	});
});

test("必須の質問は «いいえ» も答えに数える。任意の質問は空でよい", () => {
	const contact = emptyContact(person);
	assert.deepEqual(checkContact(contact, [question({}), question({ id: "q2", isRequired: false })], isFree), {
		answers: { q1: "answerMissing" },
	});
	assert.deepEqual(checkContact({ ...contact, answers: { q1: false } }, [question({})], isFree), {});
	assert.deepEqual(checkContact({ ...contact, answers: { q1: [] } }, [question({ kind: "multi_select" })], isFree), {
		answers: { q1: "answerMissing" },
	});
});

test("決まりへの同意は、決まりがある予約でだけ求める", () => {
	assert.deepEqual(checkContact(emptyContact(person), [], needsAgreement), { agree: "agreeMissing" });
	assert.deepEqual(checkContact({ ...emptyContact(person), hasAgreed: true }, [], needsAgreement), {});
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
