import test from "node:test";
import assert from "node:assert/strict";
import {
	checkText,
	chooseChannel,
	defaultText,
	formatMessageTime,
	maskRecipient,
	MESSAGE_CHANNELS,
	MESSAGE_KINDS,
	MESSAGE_LANGUAGES,
	messageLanguageOf,
	messageVars,
	renderMessage,
	smsSize,
	type MessageFacts,
} from "..";

const facts: MessageFacts = {
	guestName: "見本 花子",
	storeName: "見本食堂",
	storePhone: "03-0000-0000",
	storeAddress: "東京都見本区 1-1",
	timeZone: "Asia/Tokyo",
	startMs: Date.parse("2026-12-24T19:00:00+09:00"),
	partySize: 4,
	courseNames: ["冬の鍋コース"],
	code: "ABC234",
	url: "https://example.com/m/token",
	deadlineMs: Date.parse("2026-12-24T18:30:00+09:00"),
	amount: "¥4,000",
};

test("既定の文は、どの種類・言語でも保存の検査を通り、差し込みが残らない", () => {
	for (const kind of MESSAGE_KINDS) {
		for (const channel of MESSAGE_CHANNELS) {
			for (const language of MESSAGE_LANGUAGES) {
				const where = `${kind}/${channel}/${language}`;
				assert.deepEqual(checkText(kind, channel, defaultText(kind, channel, language)), [], where);
				const text = renderMessage({ kind, channel, language }, messageVars(facts, language));
				assert.doesNotMatch(`${text.subject ?? ""}\n${text.body}`, /[{}]|undefined|null/, where);
				if (channel === "sms") assert.ok(smsSize(text.body).segments <= 3, where);
			}
		}
	}
});

test("店が直した文: 使えない差し込みと、抜けた確認ページを見つける", () => {
	assert.deepEqual(checkText("confirmed", "email", { subject: "予約", body: "{お名前}様 {締切} {なまえ}" }), [
		{ code: "unknown", name: "締切" },
		{ code: "unknown", name: "なまえ" },
		{ code: "missing", placeholder: "url" },
	]);
	assert.deepEqual(checkText("cancelled", "sms", { subject: null, body: " " }), [{ code: "empty", field: "body" }]);
	assert.deepEqual(checkText("thanks", "sms", { subject: null, body: "あ".repeat(401) }), [
		{ code: "too_long", field: "body", max: 400 },
	]);
});

test("値の無い差し込みは空にして、空行を重ねない。件名に改行を入れない", () => {
	const vars = messageVars({ ...facts, storePhone: null, storeAddress: null, courseNames: [] }, "ja");
	const text = renderMessage({ kind: "confirmed", channel: "email", language: "ja" }, vars);
	assert.doesNotMatch(text.body, /\n{3}|コース|\n$/);
	const subject = renderMessage({ kind: "thanks", channel: "email", language: "ja" }, vars, {
		subject: "{お名前}\r\nBcc: x@example.com",
	}).subject;
	assert.equal(subject, "見本 花子 Bcc: x@example.com");
});

test("客の名前に { } があっても、差し込みとして読まない", () => {
	const vars = messageVars({ ...facts, guestName: "{確認ページ}" }, "ja");
	const text = renderMessage({ kind: "thanks", channel: "email", language: "ja" }, vars);
	assert.match(text.body, /^\{確認ページ\} 様/);
});

test("時刻は店の時刻で、客の言語で書く", () => {
	assert.equal(formatMessageTime(facts.startMs!, "Asia/Tokyo", "ja"), "12月24日(木) 19:00");
	assert.equal(formatMessageTime(facts.startMs!, "Asia/Tokyo", "en"), "Thu, Dec 24, 19:00");
	assert.equal(formatMessageTime(Date.parse("2026-12-24T15:30:00Z"), "Asia/Tokyo", "ja"), "12月25日(金) 0:30");
});

test("送り先: メールが先、無ければ携帯。固定電話だけの客には送らない。記録では伏せる", () => {
	assert.equal(chooseChannel({ email: "a@example.com", phoneE164: "+819000000000" })?.channel, "email");
	assert.equal(chooseChannel({ email: null, phoneE164: "+819000000000" })?.channel, "sms");
	assert.equal(chooseChannel({ email: null, phoneE164: "+81300000000" }), null);
	assert.equal(chooseChannel({ email: null, phoneE164: null }), null);
	assert.equal(maskRecipient("email", "hanako@example.com"), "h***@example.com");
	assert.equal(maskRecipient("sms", "+819000001234"), "…1234");
});

test("言語の書き方の違いを 5 つに寄せる", () => {
	const cases = { ja: "ja", "en-US": "en", zh_HK: "zh-Hant", "zh-TW": "zh-Hant", zh: "zh-Hans", ko: "ko", es: "en" };
	for (const [from, to] of Object.entries(cases)) assert.equal(messageLanguageOf(from), to, from);
	assert.equal(messageLanguageOf(null), "ja");
});

test("SMS の通数。絵文字や日本語が 1 字入ると 70 字で数える", () => {
	assert.deepEqual(smsSize("a".repeat(160)), { length: 160, segments: 1 });
	assert.deepEqual(smsSize("a".repeat(161)), { length: 161, segments: 2 });
	assert.deepEqual(smsSize("あ".repeat(70)), { length: 70, segments: 1 });
	assert.deepEqual(smsSize("あ".repeat(71)), { length: 71, segments: 2 });
});
