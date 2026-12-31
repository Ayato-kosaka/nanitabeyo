import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { answerReportInput, commentReplyInput } from "../../contracts/voices";
import {
	COMMENT_MAX,
	COMMENT_NOTICE,
	COMMENT_NOTICE_KINDS,
	COMMENT_NOTICE_TEXTS,
	isCommentBody,
} from "../reviewComment";

test("空白だけの本文を断り、先頭の字下げと改行はそのまま受け付ける (番号 343〜346・366〜369)", () => {
	for (const body of ["", " ", "　", "\n\t", "\u00a0", "\u200b", " 　\u200b\n"])
		assert.equal(isCommentBody(body), false, JSON.stringify(body));
	for (const body of ["　おいしかったです。\n\n　また行きます。\n", "👍", "あ\u200b"]) {
		assert.equal(isCommentBody(body), true, JSON.stringify(body));
		const input = { id: "00000000-0000-4000-8000-000000000001", body };
		assert.equal(commentReplyInput.parse(input).body, body);
	}
	// 対になっていないサロゲートは、文字として保存できない
	for (const body of [null, undefined, 1, "保存できない文字\0", "途中で切れた絵文字\uD83C", "\uDF63"])
		assert.equal(isCommentBody(body), false, JSON.stringify(body));
});

test("文字数は、絵文字を 1 文字と数える", () => {
	assert.equal(isCommentBody("🍣".repeat(COMMENT_MAX)), true);
	assert.equal(isCommentBody("🍣".repeat(COMMENT_MAX + 1)), false);
});

test("通知の種類ごとに、アプリの全言語の文がある", () => {
	for (const [language, file] of Object.entries({
		ar: "ar-SA",
		en: "en-US",
		es: "es-ES",
		fr: "fr-FR",
		hi: "hi-IN",
		ja: "ja-JP",
		ko: "ko-KR",
		zh: "zh-CN",
	})) {
		const path = join(__dirname, `../../../app-expo/locales/${file}.json`);
		const { Notifications } = JSON.parse(readFileSync(path, "utf8"));
		assert.deepEqual(Object.keys(Notifications.notification[COMMENT_NOTICE]).sort(), [...COMMENT_NOTICE_KINDS].sort());
		for (const kind of COMMENT_NOTICE_KINDS)
			assert.ok(
				COMMENT_NOTICE_TEXTS[kind][language as keyof (typeof COMMENT_NOTICE_TEXTS)["reply"]],
				`${kind} ${language}`,
			);
	}
});

test("店舗の回答に添える店名は、任意とし、空白だけの店名を断る", () => {
	assert.deepEqual(answerReportInput.parse({ answer: "accepted" }), { answer: "accepted" });
	assert.equal(answerReportInput.parse({ answer: "accepted", name: " 新しい店名 " }).name, "新しい店名");
	assert.equal(answerReportInput.safeParse({ answer: "accepted", name: " " }).success, false);
});
