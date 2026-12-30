import test from "node:test";
import assert from "node:assert/strict";
import {
	checkText,
	chooseChannel,
	defaultText,
	formatMessageTime,
	formatShortTime,
	isTextable,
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
				const text = renderMessage({ kind, channel, language }, messageVars(facts, language, channel));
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

test("SMS の日時は短い書き方にする。言語ごとの曜日を使い、英語は月を文字で書く", () => {
	const at = facts.startMs!;
	assert.equal(formatShortTime(at, "Asia/Tokyo", "ja"), "12/24(木)19:00");
	assert.equal(formatShortTime(at, "Asia/Tokyo", "zh-Hant"), "12/24(四)19:00");
	assert.equal(formatShortTime(at, "Asia/Tokyo", "zh-Hans"), "12/24(四)19:00");
	assert.equal(formatShortTime(at, "Asia/Tokyo", "ko"), "12/24(목)19:00");
	assert.equal(formatShortTime(at, "Asia/Tokyo", "en"), "Dec 24 19:00");
	assert.equal(formatShortTime(Date.parse("2027-01-04T15:05:00Z"), "Asia/Tokyo", "ja"), "1/5(火)0:05");
});

test("#2267 既定の SMS は、店舗名が 10 字、人数と月日が 2 桁でも 1 通に収まる", () => {
	const longest: MessageFacts = {
		...facts,
		storeName: "見本食堂みほん丸の内",
		// 短い URL。ドメイン 14 字 + 予約は /m/、支払いは /pay/ + コード 12 字
		url: "https://aa.example.com/m/mAbCdEf01234",
		partySize: 10,
		amount: "¥10,000",
	};
	assert.equal(longest.storeName.length, 10);
	for (const kind of MESSAGE_KINDS) {
		for (const language of MESSAGE_LANGUAGES) {
			// 英語の空席のお知らせだけは、返信の期限を書くと収まらない（店舗名が英数字なら 1 通）
			const isException = kind === "waitlist_open" && language === "en";
			const url = kind === "payment_request" ? "https://aa.example.com/pay/pAbCdEf01234" : longest.url;
			const { body } = renderMessage(
				{ kind, channel: "sms", language },
				messageVars({ ...longest, url }, language, "sms"),
			);
			const { length, segments } = smsSize(body);
			assert.equal(segments, isException ? 2 : 1, `${kind}/${language}: ${length} 字\n${body}`);
		}
	}
	const latin = messageVars({ ...longest, storeName: "Sample Dining Marunouchi" }, "en", "sms");
	const { body } = renderMessage({ kind: "waitlist_open", channel: "sms", language: "en" }, latin);
	assert.equal(smsSize(body).segments, 1);
});

test("日本語の既定の SMS は、店舗名が 22 字でも、店舗名・日時・人数・URL を残して 1 通に収まる", () => {
	const longName: MessageFacts = {
		...facts,
		storeName: "見本食堂と季節の土鍋ごはん東京丸の内駅前本店",
		partySize: 10,
		amount: "¥10,000",
	};
	assert.equal(longName.storeName.length, 22);
	for (const kind of MESSAGE_KINDS) {
		const host = "aa.example.com";
		const path = kind === "payment_request" ? "/pay/pAbCdEf01234" : "/m/mAbCdEf01234";
		const input = { kind, channel: "sms", language: "ja" } as const;
		const { body } = renderMessage(input, messageVars({ ...longName, url: `https://${host}${path}` }, "ja", "sms"));
		const { length, segments } = smsSize(body);
		assert.equal(segments, 1, `${kind}: ${length} 字\n${body}`);
		// 既定の文にある情報は、短くしても残る
		const standard = defaultText(kind, "sms", "ja").body;
		assert.ok(body.startsWith(`${longName.storeName}\n`), body);
		if (standard.includes("{日時}")) assert.match(body, /12\/24(\(木\)| )19:00/);
		if (standard.includes("{締切}")) assert.match(body, /12\/24(\(木\)| )18:30/);
		if (standard.includes("{人数}")) assert.match(body, /10名/);
		if (standard.includes("{確認ページ}")) assert.ok(body.endsWith(`${host}${path}`), body);
		if (standard.includes("{店の電話}")) assert.ok(body.endsWith("03-0000-0000"), body);
		if (standard.includes("{金額}")) assert.match(body, /¥10,000/);
	}
});

test("日本語の既定の SMS は、長い分だけ短くする。1 通に収められない長さの店舗名では、短くせずに 2 通とする", () => {
	const bodyOf = (nameLength: number) =>
		renderMessage(
			{ kind: "confirmed", channel: "sms", language: "ja" },
			messageVars(
				{ ...facts, storeName: "あ".repeat(nameLength), url: "https://aa.example.com/m/mAbCdEf01234" },
				"ja",
				"sms",
			),
		).body;
	const [scheme, page] = ["https://", "aa.example.com/m/mAbCdEf01234"];
	const name = (length: number) => "あ".repeat(length);
	// 既定の文は、店舗名を除いて 59 字（予約確定 4 + 日時 13 + 空白 1 + 人数 2 + 改行 2 + URL 37）
	assert.equal(bodyOf(11), `${name(11)}\n予約確定12/24(木)19:00 4名\n${scheme}${page}`);
	assert.equal(bodyOf(12), `${name(12)}\n予約確定12/24 19:00 4名\n${scheme}${page}`);
	assert.equal(bodyOf(14), `${name(14)}\n確定12/24 19:00 4名\n${scheme}${page}`);
	assert.equal(bodyOf(16), `${name(16)}\n予約確定12/24(木)19:00 4名\n${page}`);
	assert.equal(bodyOf(20), `${name(20)}\n予約確定12/24 19:00 4名\n${page}`);
	assert.equal(bodyOf(23), `${name(23)}\n確定12/24 19:00 4名\n${page}`);
	for (let length = 1; length <= 23; length++) assert.equal(smsSize(bodyOf(length)).segments, 1, bodyOf(length));
	assert.equal(bodyOf(24), `${name(24)}\n予約確定12/24(木)19:00 4名\n${scheme}${page}`);
	assert.equal(smsSize(bodyOf(24)).segments, 2);
});

test("店舗が直した文・日本語以外の文・メールは、店舗名が長くても短くしない", () => {
	const long = { ...facts, storeName: "見本食堂と季節の土鍋ごはん東京丸の内駅前本店" };
	const standard = defaultText("confirmed", "sms", "ja").body;
	const jaSms = { kind: "confirmed", channel: "sms", language: "ja" } as const;
	const ja = messageVars(long, "ja", "sms");
	const edited = renderMessage(jaSms, ja, { body: `${standard}\nお待ちしています` });
	assert.equal(edited.body, `${long.storeName}\n予約確定12/24(木)19:00 4名\n${facts.url}\nお待ちしています`);
	// 既定の文と同じ文は «直していない» と数える。入力欄の見本と、実際に送信する文が一致する
	assert.equal(renderMessage(jaSms, ja, { body: standard }).body, renderMessage(jaSms, ja).body);

	const filled = (template: string, vars: Record<string, string | undefined>) =>
		template
			.replace("{店名}", long.storeName)
			.replace("{日時}", vars.dateTime ?? "")
			.replace("{人数}", vars.party ?? "")
			.replace("{確認ページ}", facts.url!);
	for (const language of MESSAGE_LANGUAGES.filter((name) => name !== "ja")) {
		const vars = messageVars(long, language, "sms");
		const { body } = renderMessage({ kind: "confirmed", channel: "sms", language }, vars);
		assert.equal(body, filled(defaultText("confirmed", "sms", language).body, vars), language);
	}
	const email = renderMessage({ ...jaSms, channel: "email" }, messageVars(long, "ja", "email")).body;
	assert.ok(email.includes("12月24日(木) 19:00") && email.includes(facts.url!), email);
});

test("電話番号を登録していない店舗の SMS に、空の行を残さない", () => {
	const vars = messageVars({ ...facts, storePhone: null }, "ja", "sms");
	const { body } = renderMessage({ kind: "cancelled", channel: "sms", language: "ja" }, vars);
	assert.equal(body, "見本食堂\n12/24(木)19:00 4名のご予約を取り消しました。");
});

test("SMS は国内の携帯電話だけに送信する", () => {
	for (const phone of ["+816012345678", "+817012345678", "+818012345678", "+819012345678"]) {
		assert.equal(isTextable(phone), true, phone);
	}
	for (const phone of ["+81300000000", "+815012345678", "+12025550123", "+886912345678", "+8190123456789", "", null]) {
		assert.equal(isTextable(phone), false, String(phone));
	}
});

test("送り先: メールが先、無ければ携帯。固定電話だけの客には送らない。記録では伏せる", () => {
	assert.equal(chooseChannel({ email: "a@example.com", phoneE164: "+819000000000" })?.channel, "email");
	assert.equal(chooseChannel({ email: null, phoneE164: "+819000000000" })?.channel, "sms");
	assert.equal(chooseChannel({ email: null, phoneE164: "+81300000000" }), null);
	assert.equal(chooseChannel({ email: null, phoneE164: null }), null);
	const both = { email: "a@example.com", phoneE164: "+819000000000" };
	assert.deepEqual(chooseChannel(both, "sms"), { channel: "sms", to: "+819000000000" });
	assert.equal(chooseChannel({ email: "a@example.com", phoneE164: "+81300000000" }, "sms")?.channel, "email");
	assert.equal(maskRecipient("email", "hanako@example.com"), "h***@example.com");
	assert.equal(maskRecipient("sms", "+819000001234"), "…1234");
});

test("言語の書き方の違いを 5 つに寄せる", () => {
	const cases = { ja: "ja", "en-US": "en", zh_HK: "zh-Hant", "zh-TW": "zh-Hant", zh: "zh-Hans", ko: "ko", es: "en" };
	for (const [from, to] of Object.entries(cases)) assert.equal(messageLanguageOf(from), to, from);
	assert.equal(messageLanguageOf(null), "ja");
});

test("SMS の通数。絵文字や日本語が 1 字入ると 70 字で数える", () => {
	const cases: [string, number, number, number][] = [
		["", 0, 0, 160],
		["a".repeat(160), 160, 1, 160],
		["a".repeat(161), 161, 2, 306],
		["a".repeat(306), 306, 2, 306],
		["a".repeat(307), 307, 3, 459],
		["あ".repeat(70), 70, 1, 70],
		["あ".repeat(71), 71, 2, 134],
		["あ".repeat(134), 134, 2, 134],
		["あ".repeat(135), 135, 3, 201],
		// 日本語が 1 字でも入ると、英数字も 70 字で数える
		[`${"a".repeat(70)}あ`, 71, 2, 134],
		// 改行は 1 字、英数字だけの SMS の一部の記号は 2 字、絵文字は 2 字
		["a\nb", 3, 1, 160],
		["a{b}", 6, 1, 160],
		["🍣", 2, 1, 70],
	];
	for (const [text, length, segments, limit] of cases) {
		const { single, ...size } = smsSize(text);
		assert.deepEqual(size, { length, segments, limit }, JSON.stringify(text.slice(0, 12)));
		assert.equal(single, [70, 134, 201].includes(limit) ? 70 : 160);
	}
});
