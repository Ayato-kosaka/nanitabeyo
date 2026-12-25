import test from "node:test";
import assert from "node:assert/strict";
import { assessCall, correctionOf } from "../assess";
import { createVoiceSession } from "../desk";
import { SCENARIOS } from "../scenarios";
import type { VoiceSession } from "../types";
import { play } from "./runScenario";

const start = createVoiceSession({ callId: "call-1", callerPhoneE164: null, nowMs: 0 });
const said = (text: string, written: VoiceSession["written"] = []): VoiceSession => ({
	...start,
	written,
	turns: [{ seq: 1, speaker: "ai", text, atMs: 0, isInterrupted: false }],
});
const booked = { kind: "create", reservationId: "r1", code: "A1", isRequest: false } as const;

test("書けていない手続きを «済んだ» と話したら、訂正して «要確認» にする", () => {
	for (const text of [
		"お取りしました。",
		"はい、1月9日の夜7時でお取りいたしました。",
		"ご予約が確定いたしました。",
		"ご予約を承りました。",
		"ご予約が取れました。",
		"ご予約を夜の8時に変更いたしました。",
		"ご予約を取り消しました。",
		"キャンセルを承りました。",
	]) {
		assert.notEqual(correctionOf(said(text)), null, text);
		assert.deepEqual(assessCall(said(text)), { confidence: "low", doubts: ["claimed"] }, text);
	}
	// 店の返事を待っているだけの予約を «お取りした» と言うのも、事実と違う
	assert.notEqual(correctionOf(said("お取りしました。", [{ ...booked, isRequest: true }])), null);
});

test("書けている手続きと、済んだと言っていない文は、訂正しない", () => {
	assert.equal(correctionOf(said("お取りしました。", [booked])), null);
	for (const text of [
		"こちらでお取りしてよろしいですか。",
		"その時間は、お取りできませんでした。",
		"人数を3名に変更しました。",
		"お申し込みを承りました。店から確定のご連絡をします。まだ確定ではございません。",
		"キャンセル待ちを承りました。",
		"取り消しのご希望を承りました。店からご連絡します。それまで、ご予約は残っています。",
		"失礼いたしました。ご予約は、まだ確定しておりません。",
	])
		assert.equal(correctionOf(said(text)), null, text);
});

test("台本どおりに取れた予約の多くは、確かめなくてよい", async () => {
	const levels = new Map<string | null, string[]>();
	for (const scenario of SCENARIOS) {
		const { session } = await play(scenario);
		const { confidence, doubts } = assessCall(session);
		levels.set(confidence, [...(levels.get(confidence) ?? []), `${scenario.id} ${doubts}`]);
	}
	const count = (level: string) => levels.get(level)?.length ?? 0;
	const shown = JSON.stringify([...levels].filter(([level]) => level !== null && level !== "high"));
	// 要確認が多すぎると、店の人は見なくなる
	assert.ok(count("low") <= 5, shown);
	assert.ok(count("high") >= count("medium") * 5, shown);
});
