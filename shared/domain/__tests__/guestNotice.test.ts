import test from "node:test";
import assert from "node:assert/strict";
import { GUEST_NOTICE_KINDS, guestNoticeText, NOTICE_LANGUAGES, noticeLanguageOf } from "../guestNotice";
import { toInstant } from "../serviceDate";

const at = (date: string, minute: number) => toInstant(date, minute, "Asia/Tokyo").getTime();
const facts = { startMs: at("2026-12-25", 19 * 60), timeZone: "Asia/Tokyo", partySize: 2 };

test("店の時刻と人数を、画面と同じ書き方で出す", () => {
	assert.equal(guestNoticeText("confirmed", facts, "ja"), "12月25日(金) 19:00 2名の予約が確定しました。");
	assert.equal(
		guestNoticeText("confirmed", { ...facts, startMs: at("2026-12-25", 25 * 60 + 30) }, "ja"),
		"12月25日(金) 翌1:30 2名の予約が確定しました。",
	);
	assert.match(guestNoticeText("reminder", { ...facts, partySize: 1 }, "en"), /Fri, Dec 25 19:00, 1 person\./);
	assert.match(
		guestNoticeText("waitlist_open", { ...facts, deadlineMs: at("2026-12-24", 21 * 60) }, "ja"),
		/^12月25日\(金\) 2名のお席が空きました。12月24日\(木\) 21:00まで/,
	);
});

test("どの言語でも、値の抜けが無く、数字は 0〜9", () => {
	for (const language of NOTICE_LANGUAGES) {
		for (const kind of GUEST_NOTICE_KINDS) {
			const text = guestNoticeText(kind, { ...facts, deadlineMs: facts.startMs }, language);
			assert.doesNotMatch(text, /[{}]|undefined|[٠-٩]/, `${language} ${kind}`);
			if (kind !== "visit_followup") assert.match(text, /25/, `${language} ${kind}`);
		}
	}
});

test("アプリに無い言語は英語にする", () => {
	assert.equal(noticeLanguageOf("zh-TW"), "zh");
	assert.equal(noticeLanguageOf("de-DE"), "en");
	assert.equal(noticeLanguageOf(null), "en");
});
