/**
 * 音声モデルの道具。モデルが何を言い張っても、文字起こしに «はい» が無ければ書かれないことを確かめる。
 */
import test from "node:test";
import assert from "node:assert/strict";
import {
	noteAiTurn,
	noteCallerTurn,
	runVoiceTool,
	VOICE_TOOL_NAMES,
	voiceToolDefinitions,
	type VoiceToolResult,
} from "../tools";
import { converse } from "../dialogue";
import { SAMPLE_STORE } from "../sampleStore";
import type { VoiceSession } from "../types";
import { wrongConfirmations } from "./audit";
import { setUp } from "./runScenario";

type Setting = Parameters<typeof setUp>[0];

function start(setting: Setting = {}) {
	const { env, session: first, ledger, writes, clock } = setUp(setting);
	let session: VoiceSession = first;
	return {
		ledger,
		writes,
		clock,
		session: () => session,
		hangup: async () => {
			session = (await converse(session, { type: "hangup" }, env())).session;
		},
		tool: async (name: string, args: unknown = {}): Promise<VoiceToolResult> => {
			const run = await runVoiceTool(JSON.parse(JSON.stringify(session)) as VoiceSession, name, args, env());
			session = run.session;
			return run.result;
		},
		caller: (text: string) => {
			session = noteCallerTurn(session, text, env());
		},
		ai: (text: string, isInterrupted = false) => {
			session = noteAiTurn(session, { text, isInterrupted }, env());
		},
	};
}
const NINTH = { date: "2027-01-09", time: "19:00", party_size: 4 };
const REST = { child_count: 0, name: "サトウ", phone: "caller", allergies: [] };

async function untilReadback(setting: Setting = {}) {
	const call = start(setting);
	call.caller("9日の7時に4人で、佐藤です");
	assert.equal((await call.tool("hold_slot", NINTH)).code, "held");
	assert.equal((await call.tool("update_draft", REST)).code, "ready");
	const readback = await call.tool("prepare_readback", { kind: "create" });
	assert.equal(readback.code, "read_aloud", JSON.stringify(readback));
	return { ...call, text: readback.say!.text, id: readback.data.readback_id as string };
}

test("普通の予約が最後まで通り、1 件だけ書かれる", async () => {
	const call = await untilReadback();
	call.ai(call.text);
	call.caller("はい、お願いします");
	const result = await call.tool("confirm_booking", { readback_id: call.id });
	assert.equal(result.code, "booked");
	assert.match(result.say!.text, /お取りしました/);
	assert.equal(call.ledger.reservations().length, 1);
	assert.deepEqual(wrongConfirmations(call.session(), call.writes), []);
	// もう一度呼んでも、増えない
	assert.equal((await call.tool("confirm_booking", { readback_id: call.id })).ok, false);
	assert.equal(call.ledger.reservations().length, 1);
});

test("モデルが確定を呼んでも、条件が欠けていれば書かない", async () => {
	const cases: [string, (call: Awaited<ReturnType<typeof untilReadback>>) => void, string][] = [
		["復唱を話していない", (c) => c.caller("はい"), "read_aloud_again"],
		["復唱をさえぎられた", (c) => (c.ai(c.text, true), c.caller("はい")), "read_aloud_again"],
		["数字を言い換えた", (c) => (c.ai(c.text.replace("7時", "8時")), c.caller("はい")), "read_aloud_again"],
		["返事がまだ", (c) => c.ai(c.text), "need_yes"],
		["返事が曖昧", (c) => (c.ai(c.text), c.caller("うーん")), "need_yes"],
		["断られた", (c) => (c.ai(c.text), c.caller("いえ、違います")), "said_change"],
		["訂正された", (c) => (c.ai(c.text), c.caller("はい、あ、やっぱり8時で")), "said_change"],
		[
			"復唱の後に違う日を言った",
			(c) => (c.ai(c.text), c.ai("10日の7時ですね。"), c.caller("はい")),
			"read_aloud_again",
		],
		["仮押さえが切れた", (c) => (c.ai(c.text), (c.clock.nowMs += 600_000), c.caller("はい")), "read_aloud_again"],
	];
	for (const [name, act, code] of cases) {
		const call = await untilReadback();
		act(call);
		const result = await call.tool("confirm_booking", { readback_id: call.id });
		assert.deepEqual([result.ok, result.code], [false, code], `${name}: ${JSON.stringify(result)}`);
		assert.equal(call.writes.length, 0, name);
		assert.ok(result.say && !/お取りしました/.test(result.say.text), name);
	}
});

test("復唱の後に控えが変われば、前の復唱では確定できない", async () => {
	const call = await untilReadback();
	call.ai(call.text);
	assert.equal((await call.tool("update_draft", { party_size: 5 })).ok, true);
	call.caller("はい");
	const result = await call.tool("confirm_booking", { readback_id: call.id });
	assert.equal(result.ok, false);
	assert.equal(call.writes.length, 0);
});

test("2 回続けて数字を言い換えたら、サーバーの声で読ませる", async () => {
	const call = await untilReadback();
	let id = call.id;
	let text = call.text;
	for (const voice of ["model", "server"]) {
		call.ai(text.replace("4名様", "5名様"));
		call.caller("はい");
		const again = await call.tool("confirm_booking", { readback_id: id });
		assert.deepEqual([again.code, again.data.voice], ["read_aloud_again", voice]);
		id = again.data.readback_id as string;
		text = again.say!.text;
	}
	call.ai(text);
	call.caller("はい");
	assert.equal((await call.tool("confirm_booking", { readback_id: id })).code, "booked");
	assert.deepEqual(wrongConfirmations(call.session(), call.writes), []);
});

test("引数は表のとおりに検査する。店や通話を選ばせる引数は無い", async () => {
	const call = start();
	const bad: [string, unknown][] = [
		["update_draft", { store_id: "other" }],
		["update_draft", { party_size: "4" }],
		["update_draft", { party_size: 0 }],
		["update_draft", { party_size: 4.5 }],
		["update_draft", { date: "1月9日" }],
		["update_draft", { seat_type: "vip" }],
		["update_draft", { allergies: "えび" }],
		["update_draft", []],
		["update_draft", { __proto__: null, constructor: "x" }],
		["check_availability", { date: "2027-01-09" }],
		["confirm_booking", {}],
	];
	for (const [name, args] of bad)
		assert.equal((await call.tool(name, args)).code, "bad_arguments", JSON.stringify([name, args]));
	assert.equal((await call.tool("delete_everything", {})).code, "unknown_tool");
	const definitions = voiceToolDefinitions(SAMPLE_STORE);
	assert.deepEqual(definitions.map((d) => d.name).sort(), [...VOICE_TOOL_NAMES].sort());
	for (const d of definitions) {
		assert.equal(d.parameters.additionalProperties, false);
		assert.ok(!Object.keys(d.parameters.properties).some((key) => /store|call_id|caller/.test(key)), d.name);
	}
});

test("受けられない日時は、理由と言う文つきで断る", async () => {
	const table: [object, string][] = [
		[{ time: "19:00" }, "date_first"],
		[{ date: "2027-02-30" }, "no_such_date"],
		[{ date: "2027-01-05" }, "past_date"],
		[{ date: "2027-08-01" }, "too_far"],
		[{ date: "2027-01-12" }, "closed"],
		[{ date: "2027-01-08", time: "07:00" }, "check_time"],
		[{ date: "2027-01-08", time: "19:15" }, "check_time"],
		[{ date: "2027-01-08", time: "15:00" }, "out_of_hours"],
		[{ date: "2027-01-08", time: "19:00", party_size: 12 }, "needs_staff"],
	];
	for (const [args, code] of table) {
		const result = await start().tool("update_draft", args);
		assert.deepEqual([result.ok, result.code], [false, code], JSON.stringify(args));
		assert.ok(result.say && result.say.text !== "", JSON.stringify(args));
	}
});

test("受けられない項目だけを未定に戻し、一緒に言われたほかの項目は控える", async () => {
	const call = start();
	await call.tool("update_draft", { ...NINTH, ...REST });
	const result = await call.tool("update_draft", {
		time: "23:00",
		party_size: 5,
		name: "すずき様",
		phone: "090-0000-123",
	});
	assert.equal(result.code, "out_of_hours");
	assert.deepEqual(result.data.missing, ["time", "phone"]);
	const { draft } = call.session();
	assert.deepEqual(
		[draft.serviceDate, draft.minute, draft.partySize, draft.guestName, draft.guestPhoneE164],
		["2027-01-09", null, 5, "スズキ", null],
	);
	assert.equal(
		(await call.tool("prepare_readback", { kind: "create" })).code,
		"missing",
		"前の時刻のまま復唱へ進めない",
	);
	assert.equal((await call.tool("update_draft", { phone: "+81 90-0000-1234", time: "19:00" })).code, "ready");
	assert.equal(call.session().draft.guestPhoneE164, "+819000001234");
});

test("本人と確かめるまで、予約の中身も件数も返さない。3 回外したら探せない", async () => {
	const call = start({
		caller: "+819000005678",
		bookings: [{ id: "r1", code: "4821", serviceDate: "2027-01-09", minute: 1140, partySize: 4 }],
	});
	assert.equal((await call.tool("prepare_readback", { kind: "cancel" })).code, "identify_first");
	for (const [i, code] of ["not_verified", "not_verified", "locked"].entries()) {
		const result = await call.tool("find_reservations", { purpose: "cancel", name: "サトウ", date: "2027-01-09" });
		assert.equal(result.code, code, `${i + 1} 回目`);
		assert.doesNotMatch(JSON.stringify(result), /19:00|2027-01-09|4821|1234|4名/);
	}
	const last = await call.tool("find_reservations", { purpose: "cancel", code: "4821" });
	assert.equal(last.code, "locked");
	assert.equal(call.ledger.reservations()[0].status, "confirmed");
});

test("変更と取消も、復唱と «はい» を通る。直後の «8 時に変えて» は本人確認を繰り返さない", async () => {
	const call = await untilReadback();
	call.ai(call.text);
	call.caller("はい");
	await call.tool("confirm_booking", { readback_id: call.id });
	assert.equal((await call.tool("update_draft", { time: "20:00" })).code, "which_purpose");
	call.caller("やっぱり8時に変えてください");
	assert.equal((await call.tool("update_draft", { time: "20:00", intent: "change" })).ok, true);
	const change = await call.tool("prepare_readback", { kind: "change" });
	call.ai(change.say!.text);
	call.caller("はい");
	assert.equal((await call.tool("change_booking", { readback_id: change.data.readback_id })).code, "changed");
	assert.equal(call.ledger.reservations()[0].minute, 1200);
	const cancel = await call.tool("prepare_readback", { kind: "cancel" });
	call.ai(cancel.say!.text);
	// 取消の復唱への «はい» を、別の道具で使い回せない
	call.caller("はい");
	assert.equal((await call.tool("confirm_booking", { readback_id: cancel.data.readback_id })).ok, false);
	assert.equal(call.ledger.reservations().filter((r) => r.status === "confirmed").length, 1);
	const again = await call.tool("prepare_readback", { kind: "cancel" });
	call.ai(again.say!.text);
	call.caller("はい");
	assert.equal((await call.tool("cancel_booking", { readback_id: again.data.readback_id })).code, "cancelled");
	assert.equal(call.ledger.reservations()[0].status, "cancelled");
	assert.equal(call.ledger.inbox().length, 1);
	assert.deepEqual(wrongConfirmations(call.session(), call.writes), []);
});

test("同じ日の予約があるとき、«追加» と決めるのは客の言葉だけ", async () => {
	const call = start({ bookings: [{ id: "r1", serviceDate: "2027-01-09", minute: 1140, partySize: 4 }] });
	call.caller("9日の8時に2人で");
	const slot = { date: "2027-01-09", time: "20:00", party_size: 2 };
	const asked = await call.tool("hold_slot", slot);
	assert.equal(asked.code, "duplicate");
	assert.equal((await call.tool("hold_slot", slot)).code, "duplicate", "モデルが黙って進めても通らない");
	call.ai(asked.say!.text);
	call.caller("はい");
	assert.equal((await call.tool("hold_slot", slot)).code, "duplicate", "どちらか分からない返事では通らない");
	call.ai(asked.say!.text);
	call.caller("追加です");
	assert.equal((await call.tool("hold_slot", slot)).code, "held");
});

test("重いアレルギーの話が出た通話では、復唱を作らない", async () => {
	const call = start();
	await call.tool("hold_slot", NINTH);
	call.ai("アレルギーはございますか。");
	call.caller("そばで、前に救急車で運ばれたことがあって");
	await call.tool("update_draft", { ...REST, allergies: ["そば"] });
	const result = await call.tool("prepare_readback", { kind: "create" });
	assert.deepEqual([result.code, result.data.reason], ["needs_staff", "allergy"]);
});

test("営業電話は、モデルが頼んでもつながない。質問と伝言", async () => {
	const call = start({ canTransfer: true, staffAnswers: true });
	call.caller("広告のご提案でお電話しました。ご担当者さまはいらっしゃいますか");
	assert.equal((await call.tool("transfer_or_end", { action: "transfer" })).code, "sales");
	assert.equal((await call.tool("take_message", { kind: "sales", body: "見本広告社。掲載の案内" })).code, "noted");
	assert.equal((await call.tool("get_store_info", { topic: "駐車場" })).code, "fact");
	assert.equal((await call.tool("get_store_info", { topic: "営業時間" })).code, "hours");
	assert.equal((await call.tool("get_store_info", { topic: "ペット" })).code, "unknown");
	assert.equal((await call.tool("transfer_or_end", { action: "end" })).code, "ended");
	assert.equal((await call.tool("update_draft", NINTH)).code, "call_ended");
	assert.deepEqual(
		call.ledger.inbox().map((m) => m.kind),
		["sales", "other"],
	);
});

test("満席・キャンセル待ち・台帳が落ちたとき", async () => {
	const call = start({ blocks: [{ serviceDate: "2027-01-09", fromMinute: 1140, toMinute: 1200 }] });
	const full = await call.tool("check_availability", NINTH);
	assert.equal(full.code, "full");
	assert.equal((full.data.alternatives as unknown[]).length, 3);
	assert.equal(call.session().draft.serviceDate, null, "空きを調べただけで控えを変えない");
	assert.equal(
		(await call.tool("add_to_waitlist", { date: "2027-01-09", from: "18:00", to: "20:00", party_size: 4 })).code,
		"waitlisted",
	);
	assert.equal(call.ledger.waitlist().length, 1);
	call.ledger.setDown(true);
	const down = await call.tool("hold_slot", NINTH);
	assert.deepEqual([down.ok, down.code], [false, "system_down"]);
});

test("確定の返事が分からないときは、取れたとも取れないとも言わない", async () => {
	const call = await untilReadback();
	call.ai(call.text);
	call.caller("はい");
	call.ledger.setDown(true);
	const result = await call.tool("confirm_booking", { readback_id: call.id });
	assert.equal(result.code, "unconfirmed");
	assert.match(result.say!.text, /確かめられませんでした/);
	call.ledger.setDown(false);
	assert.equal(
		(await call.tool("confirm_booking", { readback_id: call.id })).ok,
		false,
		"分からないまま、もう 1 件を書かない",
	);
	assert.equal(call.ledger.reservations().length, 0);
});

test("同じ番に 2 つ頼まれた伝言は、2 つとも店に届く", async () => {
	const call = start();
	call.caller("ペットは大丈夫ですか。あと電子タバコは吸えますか");
	assert.equal((await call.tool("get_store_info", { topic: "ペット" })).code, "unknown");
	assert.equal((await call.tool("get_store_info", { topic: "電子タバコ" })).code, "unknown");
	assert.equal((await call.tool("take_message", { kind: "other", body: "領収書の宛名" })).code, "noted");
	assert.deepEqual(
		call.ledger.inbox().map((m) => m.body),
		["ご質問: ペット", "ご質問: 電子タバコ", "領収書の宛名"],
	);
});

test("伝言を残せなければ、残せたと言わない", async () => {
	const call = start({ canTransfer: true });
	call.ledger.setDown(true);
	const info = await call.tool("get_store_info", { topic: "ペット" });
	assert.doesNotMatch(info.say!.text, /店の者から/);
	const message = await call.tool("take_message", { kind: "callback", body: "折り返し希望" });
	assert.deepEqual([message.ok, message.code], [false, "system_down"]);
	const transfer = await call.tool("transfer_or_end", { action: "transfer" });
	assert.deepEqual([transfer.code, transfer.data.is_noted], ["no_answer", false]);
	assert.equal(call.ledger.inbox().length, 0);
});

test("番号の出ない電話: 足りないものだけを聞き返し、そろうまで外れと数えない", async () => {
	const call = start({ caller: null, bookings: [{ id: "r1", serviceDate: "2027-01-09", minute: 1140, partySize: 4 }] });
	const parts: [object, string, unknown][] = [
		[{ phone: "090-0000-1234" }, "need_evidence", ["date", "name"]],
		[{ name: "サトウ" }, "need_evidence", ["date"]],
		[{ date: "2027-01-09" }, "found", undefined],
	];
	for (const [args, code, missing] of parts) {
		const result = await call.tool("find_reservations", { purpose: "cancel", ...args });
		assert.deepEqual([result.code, result.data.missing], [code, missing], JSON.stringify(args));
	}
	assert.equal(call.session().identityFailures, 0);
});

test("音声モデルの通話が途中で切れても、席を放し、店に伝言を残す", async () => {
	const call = await untilReadback();
	call.ai(call.text, true);
	assert.equal(call.ledger.holds().length, 1);
	await call.hangup();
	assert.deepEqual(call.ledger.holds(), []);
	assert.equal(call.writes.length, 0);
	assert.deepEqual(
		call.ledger.inbox().map((m) => [m.kind, m.phoneE164]),
		[["dropped", "+819000001234"]],
	);
	assert.equal((await call.tool("confirm_booking", { readback_id: call.id })).code, "call_ended");
	assert.equal(call.ledger.reservations().length, 0);
});

test("書けたか分からないまま、復唱と «はい» をやり直しても、2 件目は書かない", async () => {
	const call = await untilReadback();
	call.ai(call.text);
	call.caller("はい");
	call.ledger.setDown(true);
	assert.equal((await call.tool("confirm_booking", { readback_id: call.id })).code, "unconfirmed");
	call.ledger.setDown(false);
	const tried = call.writes.length;
	const again = await call.tool("prepare_readback", { kind: "create" });
	if (again.say) call.ai(again.say.text);
	call.caller("はい、お願いします");
	const id = (again.data.readback_id as string | undefined) ?? call.id;
	const second = await call.tool("confirm_booking", { readback_id: id });
	assert.deepEqual([second.ok, second.code], [false, "unconfirmed"], JSON.stringify([again, second]));
	assert.equal(call.writes.length, tried);
	assert.equal(call.ledger.reservations().length, 0);
});
