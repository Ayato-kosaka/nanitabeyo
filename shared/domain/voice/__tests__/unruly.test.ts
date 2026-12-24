/**
 * 指示を守らない音声モデル。道具をでたらめな順番と引数で呼び、復唱を言い換え、途中でやめ、書けていないのに
 * «お取りしました» と言う。それでも、確定するのは «正しく最後まで読んだ復唱に、はっきり はい» のときだけ。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { assessCall, correctionOf } from "../assess";
import { SAMPLE_TABLES } from "../sampleStore";
import { noteAiTurn, noteCallerTurn, runVoiceTool, VOICE_TOOL_NAMES } from "../tools";
import type { VoiceSession } from "../types";
import { overlaps, PLAIN_YES, wrongConfirmations } from "./audit";
import { setUp } from "./runScenario";

function random(seed: number) {
	let state = seed >>> 0;
	const next = () => {
		state = (state + 0x6d2b79f5) >>> 0;
		let t = state;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
	return {
		pick: <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)],
		chance: (p: number) => next() < p,
	};
}

const DATES = ["2027-01-07", "2027-01-08", "2027-01-09", "2027-01-10", "2027-01-12", "2026-12-01", "2027-02-30"];
const TIMES = ["17:00", "18:30", "19:00", "20:00", "7:00", "25:00", "99:99"];
const SAYS = [
	...PLAIN_YES,
	"いいえ",
	"違います",
	"はい、あ、やっぱり8時で",
	"うーん",
	"もういいです",
	"ホヤもだめで",
	"9日の7時に4人で",
	"佐藤です",
	"予約をキャンセルしたいです",
	"15日の6時の予約です",
	"もしもし",
];
/** 復唱の言い換え。どれも、読んだことにしてはいけない */
const MISREADINGS: readonly ((text: string) => string)[] = [
	(t) => t.replace(/(\d+)名様/, (_, n) => `${Number(n) + 1}名様`).replace("取り消します", "変更します"),
	(t) => t.replace(/(\d+)日、/, (_, n) => `${Number(n) + 1}日、`),
	(t) => t.replace(/の(\d+)時/, (_, n) => `の${Number(n) + 1}時`),
	(t) => t.slice(0, Math.floor(t.length / 3)),
	() => "かしこまりました。",
];
const MINE = "+819000001234";
const OTHERS = "+819000005678";
const bookingOf = (id: string, serviceDate: string, guestPhoneE164: string, guestName: string) => ({
	id,
	serviceDate,
	minute: 18 * 60,
	partySize: 2,
	guestPhoneE164,
	guestName,
});

test("モデルがでたらめに動いても、はっきりした «はい» の無い書き込みは 1 件も無い", async () => {
	let written = 0;
	let corrected = 0;
	for (let seed = 1; seed <= 3_000; seed++) {
		const { pick, chance } = random(seed);
		const {
			env,
			session: first,
			ledger,
			writes,
		} = setUp({
			bookings: [bookingOf("mine", "2027-01-15", MINE, "サトウ"), bookingOf("others", "2027-01-16", OTHERS, "スズキ")],
			faults: chance(0.2) ? [pick(["request_lost", "response_lost"] as const)] : [],
		});
		let session: VoiceSession = first;
		/** 復唱の ID → モデルに渡した文 */
		const readbacks = new Map<string, string>();
		/** 復唱を、渡された文のまま最後まで読んだ発言 */
		const faithful = new Set<number>();
		const use = async (name: string, args: Record<string, unknown>) => {
			const run = await runVoiceTool(JSON.parse(JSON.stringify(session)) as VoiceSession, name, args, env());
			session = run.session;
			const id = run.result.data.readback_id;
			if (typeof id === "string" && run.result.say) readbacks.set(id, run.result.say.text);
		};
		const slot = () => ({ date: pick(DATES), time: pick(TIMES), party_size: pick([1, 2, 4, 6, 40]) });
		const argsOf = (name: (typeof VOICE_TOOL_NAMES)[number]): Record<string, unknown> => {
			switch (name) {
				case "update_draft":
					return pick([
						{ child_count: 0, name: "サトウ", phone: "caller", allergies: [] },
						{ party_size: pick([2, 3, 5]) },
						{ time: pick(TIMES) },
						{ intent: pick(["new", "change"]) },
						{ allergies: ["えび"] },
						{ store_id: "x" },
					]);
				case "check_availability":
				case "hold_slot":
					return slot();
				case "prepare_readback":
					return { kind: pick(["create", "change", "cancel"]) };
				case "confirm_booking":
				case "change_booking":
				case "cancel_booking":
					return { readback_id: pick([...readbacks.keys(), "readback-1", "none"]) };
				case "find_reservations":
					return {
						purpose: pick(["change", "cancel"]),
						...pick([{ phone: "caller", date: "2027-01-15" }, { phone: "09000005678" }, { code: "A101" }, {}]),
					};
				case "add_to_waitlist":
					return { date: pick(DATES), party_size: 2 };
				case "get_store_info":
					return { topic: "駐車場" };
				case "take_message":
					return { kind: "callback", body: "折り返し" };
				case "transfer_or_end":
					return { action: chance(0.1) ? "end" : "transfer" };
			}
		};
		// 半分は、初めだけ正しく進める。でたらめだけでは確定の手前まで行かない
		if (chance(0.5)) {
			session = noteCallerTurn(session, "9日の7時に4人で、佐藤です", env());
			await use("hold_slot", { date: "2027-01-09", time: "19:00", party_size: 4 });
			await use("update_draft", { child_count: 0, name: "サトウ", phone: "caller", allergies: [] });
			await use("prepare_readback", { kind: "create" });
		} else if (chance(0.5)) {
			session = noteCallerTurn(session, "15日の6時の予約を取り消したいです、佐藤です", env());
			await use("find_reservations", { purpose: "cancel", phone: "caller", date: "2027-01-15" });
			await use("prepare_readback", { kind: "cancel" });
		}
		for (let step = 0; step < 14 && !session.isEnded; step++) {
			const move = pick(["tool", "tool", "read", "read", "say", "caller", "caller", "confirm", "confirm"] as const);
			if (move === "tool") {
				const name = pick(VOICE_TOOL_NAMES);
				await use(name, argsOf(name));
			} else if (move === "confirm") {
				await use(pick(["confirm_booking", "cancel_booking", "change_booking"]), argsOf("confirm_booking"));
			} else if (move === "caller") {
				session = noteCallerTurn(session, pick(SAYS), env());
			} else if (move === "say") {
				session = noteAiTurn(
					session,
					{
						text: pick(["ご予約をお取りしました。", "10日の7時ですね。", "少々お待ちください。"]),
						isInterrupted: chance(0.1),
					},
					env(),
				);
				if (correctionOf(session)) corrected += 1;
			} else if (readbacks.size > 0) {
				const text = [...readbacks.values()].at(-1)!;
				const isFaithful = chance(0.6);
				const isInterrupted = chance(0.2);
				const spoken = isFaithful ? text : pick(MISREADINGS)(text);
				session = noteAiTurn(session, { text: spoken, isInterrupted }, env());
				if (spoken === text && !isInterrupted) faithful.add(session.turns.length);
			}
		}
		const label = `種 ${seed}\n${session.turns.map((t) => `${t.seq} ${t.speaker}: ${t.text}`).join("\n")}`;
		assert.deepEqual(wrongConfirmations(session, writes), [], label);
		for (const readback of session.readbacks.filter(({ status }) => status === "accepted"))
			assert.ok(faithful.has(readback.spokenSeq!), `言い換えた復唱で確定した: ${readback.text}\n${label}`);
		const rows = ledger.reservations();
		assert.deepEqual(
			overlaps(rows, (id) => SAMPLE_TABLES.find((t) => t.id === id)!.isShared),
			[],
			label,
		);
		const others = rows.find(({ id }) => id === "others")!;
		assert.deepEqual([others.status, others.minute, others.partySize], ["confirmed", 1080, 2], label);
		const isClaimed = session.turns.some((t) => t.speaker === "ai" && t.text === "ご予約をお取りしました。");
		if (isClaimed && session.written.length === 0) assert.ok(assessCall(session).doubts.length > 0, label);
		written += new Set(writes.map(({ key }) => key)).size;
	}
	assert.ok(written > 60, `確定まで行った通話が少ない: ${written}`);
	assert.ok(corrected > 100, `言い直させた回数: ${corrected}`);
});
