/**
 * 確定の関所。条件を 1 つずつ欠けさせて、必ず拒まれることを確かめる。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { toInstant } from "../../serviceDate";
import {
	checkConfirmGate,
	contradicts,
	isSpokenCorrectly,
	judgeAnswer,
	type GateInput,
	type GateReason,
} from "../gate";
import { findSameVisit, isOwnBooking, NO_EVIDENCE, sameVisitKey, voiceIdempotencyKey } from "../identity";
import { pickAlternatives } from "../offers";
import { SAMPLE_STORE } from "../sampleStore";
import { readbackWords } from "../say.ja";
import type { BookingSnapshot, LedgerBooking, Readback, ReadbackKind } from "../types";

const STORE = SAMPLE_STORE;
const NOW = toInstant("2027-01-06", 900, STORE.timeZone).getTime();
const BOOKING: BookingSnapshot = {
	serviceDate: "2027-01-09",
	minute: 1140,
	partySize: 4,
	childCount: 1,
	seatTypeId: "room",
	courseId: "chef8",
	guestName: "サトウ",
	guestPhoneE164: "+819000001234",
	allergies: ["えび"],
	request: "20時までに出たい",
};

function readbackOf(kind: ReadbackKind, snapshot: BookingSnapshot, before: BookingSnapshot | null = null): Readback {
	const words = readbackWords({ kind, snapshot, before, store: STORE, readsAllDigits: false });
	return {
		id: "rb-1",
		kind,
		snapshot,
		before,
		...words,
		readsAllDigits: false,
		status: "spoken",
		spokenSeq: 1,
		misreadCount: 0,
		acceptedSeq: null,
	};
}

/** 全部の条件がそろった状態 */
function complete(kind: ReadbackKind = "create", answer = "はい、お願いします"): GateInput {
	const before = kind === "change" ? { ...BOOKING, minute: 1200, partySize: 2, childCount: 0 } : null;
	const readback = readbackOf(kind, BOOKING, before);
	const { guestName: _n, guestPhoneE164: _p, allergies: _a, request: _r, ...slot } = BOOKING;
	return {
		kind,
		readbackId: "rb-1",
		store: STORE,
		nowMs: NOW,
		current: BOOKING,
		readbacks: [readback],
		hold: kind === "cancel" ? null : { id: "h-1", slot, expiresMs: NOW + 60_000 },
		turns: [
			{ seq: 1, speaker: "ai", text: readback.text, atMs: NOW, isInterrupted: false },
			{ seq: 2, speaker: "caller", text: answer, atMs: NOW, isInterrupted: false },
		],
		isIdentified: kind !== "create",
		duplicate: "none",
		isUncertain: false,
		isEnded: false,
	};
}
const reasonsOf = (input: GateInput): readonly GateReason[] => {
	const result = checkConfirmGate(input);
	return result.ok ? [] : result.reasons;
};

test("全部そろえば通る（作成・変更・取消）", () => {
	for (const kind of ["create", "change", "cancel"] as const) assert.deepEqual(reasonsOf(complete(kind)), [], kind);
});

test("条件が 1 つ欠けるごとに、その理由で拒む", () => {
	const base = complete();
	const [spoken, answer] = base.turns;
	const [readback] = base.readbacks;
	const { hold } = base;
	const cases: [GateReason, Partial<GateInput>][] = [
		["no_readback", { readbacks: [] }],
		["stale_readback", { readbackId: "rb-0" }],
		["stale_readback", { readbacks: [{ ...readback, status: "stale" }] }],
		["stale_readback", { readbacks: [{ ...readback, status: "accepted" }] }],
		["draft_changed", { current: { ...BOOKING, minute: 1200 } }],
		["draft_changed", { current: { ...BOOKING, allergies: ["えび", "かに"] } }],
		["draft_changed", { current: { ...BOOKING, guestPhoneE164: "+819000005678" } }],
		["draft_changed", { current: null }],
		["hold_missing", { hold: null }],
		["hold_expired", { hold: { ...hold!, expiresMs: NOW } }],
		["hold_mismatch", { hold: { ...hold!, slot: { ...hold!.slot, seatTypeId: "table" } } }],
		["not_spoken", { readbacks: [{ ...readback, status: "prepared", spokenSeq: null }] }],
		["not_spoken", { turns: [{ ...spoken, isInterrupted: true }, answer] }],
		["misread", { turns: [{ ...spoken, text: spoken.text.replace("7時", "8時") }, answer] }],
		["misread", { turns: [{ ...spoken, text: spoken.text.replace("1234", "1243") }, answer] }],
		["contradicted", { turns: [spoken, { ...spoken, seq: 2, text: "1月10日の7時ですね。" }, { ...answer, seq: 3 }] }],
		["no_answer", { turns: [spoken] }],
		["no_answer", { turns: [{ ...answer, seq: 0 }, spoken] }],
		["not_yes", { turns: [spoken, { ...answer, text: "うーん" }] }],
		["not_yes", { turns: [spoken, { ...answer, text: "結構です" }] }],
		// 何か言ったのに読み取れなかった。直したかったのかもしれないので、後の «はい» で上書きしない
		["answer_unknown", { turns: [spoken, { ...answer, text: "ホヤのほうがいいかなって" }] }],
		["answer_unknown", { turns: [spoken, { ...answer, text: "ホヤのほうがいいかなって" }, { ...answer, seq: 3 }] }],
		["said_no", { turns: [spoken, { ...answer, text: "大丈夫じゃないです" }] }],
		["said_no", { turns: [spoken, { ...answer, text: "違います" }, { ...answer, seq: 3 }] }],
		["answer_changes", { turns: [spoken, { ...answer, text: "はい、あ、やっぱり8時" }] }],
		["answer_changes", { turns: [spoken, { ...answer, text: "はい、5人です" }] }],
		["duplicate_unresolved", { duplicate: "unresolved" }],
		["previous_uncertain", { isUncertain: true }],
		["party_too_large", { store: { ...STORE, maxParty: 3 } }],
		["call_ended", { isEnded: true }],
	];
	for (const [reason, set] of cases) {
		assert.deepEqual(reasonsOf({ ...base, ...set }), [reason], `${reason}: ${JSON.stringify(set)}`);
	}
	assert.deepEqual(reasonsOf({ ...complete("cancel"), isIdentified: false }), ["identity_not_verified"]);
	assert.deepEqual(reasonsOf({ ...complete("change"), store: { ...STORE, allowChange: false } }), ["not_allowed"]);
	assert.deepEqual(reasonsOf({ ...complete("cancel"), store: { ...STORE, allowCancel: false } }), ["not_allowed"]);
});

test("足りない条件は、全部まとめて返す", () => {
	const reasons = reasonsOf({ ...complete(), hold: null, duplicate: "unresolved", isUncertain: true });
	assert.deepEqual([...reasons].sort(), ["duplicate_unresolved", "hold_missing", "previous_uncertain"]);
});

test("復唱の文は、どの日付・時刻・人数でも «正しく話した» と読み戻せる", () => {
	let count = 0;
	for (let day = 7; day <= 31; day++) {
		for (let minute = 660; minute <= 1560; minute += 30) {
			const partySize = 1 + ((day + minute / 30) % 8);
			const snapshot: BookingSnapshot = {
				...BOOKING,
				serviceDate: `2027-01-${String(day).padStart(2, "0")}`,
				minute,
				partySize,
				childCount: partySize > 1 ? day % 2 : 0,
			};
			for (const kind of ["create", "change", "cancel"] as const) {
				const before = kind === "change" ? { ...snapshot, minute: 1080, partySize: 2, childCount: 0 } : null;
				const readsAllDigits = day % 3 === 0;
				const { text } = readbackWords({ kind, snapshot, before, store: STORE, readsAllDigits });
				const about = { snapshot, before, store: STORE, nowMs: NOW, kind, readsAllDigits };
				assert.ok(isSpokenCorrectly(text, about), text);
				assert.equal(contradicts(text, about), false, text);
				// 中身が 1 つずれた復唱は、必ず見つかる
				const shifted = { ...snapshot, minute: minute + 30 };
				assert.equal(
					isSpokenCorrectly(text, { ...about, snapshot: shifted }),
					false,
					`${text} を ${minute + 30} 分と取り違えた`,
				);
				count += 1;
			}
		}
	}
	assert.ok(count > 2000);
});

/** 作った復唱を fix で書き換えてから、正しく話したことになるかを見る */
function isSpoken(fix: (text: string) => string, input: Partial<Parameters<typeof readbackWords>[0]> = {}): boolean {
	const about = {
		kind: "create" as ReadbackKind,
		snapshot: BOOKING,
		before: null,
		store: STORE,
		readsAllDigits: false,
		...input,
	};
	const { text } = readbackWords(about);
	const spoken = fix(text);
	assert.ok(spoken === text || spoken.length > 0);
	return isSpokenCorrectly(spoken, { ...about, nowMs: NOW });
}
const same = (text: string) => text;
const swap = (from: string, to: string) => (text: string) => {
	assert.ok(text.includes(from), `${from} が復唱に無い: ${text}`);
	return text.replace(from, to);
};

test("復唱から中身が 1 つ抜けても、1 つ変わっても、正しく話したことにしない", () => {
	assert.equal(isSpoken(same), true);
	const missing = [
		"1月9日、土曜日、",
		"夜の7時、",
		"大人3名様、お子さま1名様、",
		"個室、",
		"おまかせ8品のコース、",
		"お名前はサトウ様、",
		"1234",
		"アレルギーは「えび」と控えました。",
	];
	for (const words of missing) assert.equal(isSpoken(swap(words, "")), false, `${words} を読み飛ばした`);
	const wrong: [string, string][] = [
		["1月9日、土曜日", "1月10日、日曜日"],
		["夜の7時", "夜の8時"],
		["大人3名様", "大人4名様"],
		["個室", "カウンター席"],
		["おまかせ8品のコース", "季節の5品のコース"],
		["サトウ様", "スズキ様"],
		["1234", "1243"],
		["「えび」", "「そば」"],
	];
	for (const [from, to] of wrong) assert.equal(isSpoken(swap(from, to)), false, `${from} を ${to} と読んだ`);
	// 頼まれていない席・コースを足しても通さない
	const plain = { ...BOOKING, seatTypeId: null, courseId: null };
	assert.equal(isSpoken(same, { snapshot: plain }), true);
	assert.equal(isSpoken(swap("お名前は", "カウンター席、お名前は"), { snapshot: plain }), false);
});

test("変更の復唱は、前と後ろの中身が入れ替わっていれば通さない", () => {
	const before = { ...BOOKING, serviceDate: "2027-01-10", minute: 1200, partySize: 2, childCount: 0, seatTypeId: null };
	const change = { kind: "change" as const, before };
	assert.equal(isSpoken(same, change), true);
	const reversed = readbackWords({
		kind: "change",
		snapshot: { ...before },
		before: BOOKING,
		store: STORE,
		readsAllDigits: false,
	}).text;
	assert.equal(
		isSpoken(() => reversed, change),
		false,
	);
	// 変更で控えから外すアレルギーも、黙って外さない
	const dropped = { kind: "change" as const, before: { ...BOOKING, allergies: ["えび", "そば"] } };
	assert.equal(isSpoken(same, dropped), true);
	assert.equal(isSpoken(swap("アレルギーの「そば」は、控えから外します。", ""), dropped), false);
});

test("その場で確かめていない電話番号は、復唱で全部の桁を読まなければ通さない", () => {
	const all = { readsAllDigits: true };
	assert.equal(isSpoken(same, all), true);
	assert.equal(isSpoken(swap("お電話番号は090-0000-1234", "ご連絡先は下4桁、1234"), all), false);
	assert.equal(isSpoken(swap("090-0000-1234", "090-000-1234"), all), false);
	// 下 4 桁だけでよいときでも、全部の桁を話したなら全部が合っていること
	assert.equal(isSpoken(swap("下4桁、1234", "090-000-1234")), false);
	assert.equal(isSpoken(swap("下4桁、1234", "090-0000-1234")), true);
});

test("店が書いた字の中の数字を、予約の数字と取り違えない", () => {
	const store = {
		...STORE,
		cancelPolicy: "3日前の20時を過ぎますと、2名様分のキャンセル料をいただきます。",
		seatTypes: [{ id: "room", name: "6名個室", aliases: [] }],
		courses: [{ id: "chef8", name: "土曜7時の8品コース", aliases: [], itemCount: 8, priceAmount: null }],
	};
	for (const kind of ["create", "cancel"] as const) {
		assert.equal(isSpoken(same, { kind, store }), true, kind);
		assert.equal(isSpoken(swap("1月9日、土曜日", "1月10日、日曜日"), { kind, store }), false, kind);
		assert.equal(isSpoken(swap("夜の7時、", "夜の8時、"), { kind, store }), false, kind);
		assert.equal(isSpoken(swap("大人3名様", "大人2名様"), { kind, store }), false, kind);
	}
});

test("復唱と同じ中身を添えた «はい» は通し、違えば変更とみなす", () => {
	const judge = (text: string) =>
		judgeAnswer(text, { snapshot: { ...BOOKING, childCount: 0 }, store: STORE, nowMs: NOW });
	const same = ["はい、佐藤です", "はい、個室で", "はい、おまかせコースで", "はい、今週の土曜で", "はい、大人4人で"];
	for (const text of same) assert.equal(judge(text), "yes", text);
	// 幅を持たせた言い方は、復唱した時刻と同じことを言っていない
	const others = [
		"はい、7時以降で",
		"はい、7時すぎで",
		"はい、7時台で",
		"はい、7時より後で",
		"はい、7時までに",
		"はい、7時前に",
		"はい、7時ごろ",
		"はい、30分後で",
		"はい、来週で",
		"はい、9日か10日で",
		"はい、カウンターで",
		"はい、個室は嫌です",
		"はい、季節のコースで",
		"はい、鈴木です",
		"えびじゃなくてかにです",
		"えびは大丈夫です",
		"かにもだめです",
	];
	for (const text of others) assert.equal(judge(text), "change", text);
	assert.equal(judge("はい、7時で"), "yes");
	assert.equal(judge("はい、9日の7時、4人でお願いします"), "yes");
	assert.equal(judge("はい、8時で"), "change");
	assert.equal(judge("はい、あと子どもが1人います"), "change");
	assert.equal(judge("はい、キャンセルで"), "change");
	assert.equal(judge("うーん"), "unclear");
	// 聞き取れなかった人には、もう一度読む
	assert.equal(judge("え？"), "unknown");
});

test("読み上げは、聞き違えない読み方にする", () => {
	const { speech, text } = readbackWords({
		kind: "create",
		snapshot: BOOKING,
		before: null,
		store: STORE,
		readsAllDigits: true,
	});
	assert.match(text, /1月9日、土曜日、夜の7時/);
	assert.match(speech, /ココノカ/);
	assert.match(speech, /ドヨウビ/);
	assert.match(speech, /ナナジ/);
	assert.match(text, /090-0000-1234/);
	const eighth = readbackWords({
		kind: "create",
		snapshot: { ...BOOKING, serviceDate: "2027-07-08" },
		before: null,
		store: STORE,
		readsAllDigits: false,
	});
	assert.match(eighth.speech, /シチガツ|ナナガツ/);
	assert.match(eighth.speech, /ヨウカ/);
});

test("本人確認: 番号が同じなら 1 つ、違えば予約番号か «番号・日付・名字» の全部", () => {
	const booking: LedgerBooking = { ...BOOKING, id: "r1", code: "A1B2", lockNo: 1 };
	const own = "+819000001234";
	const other = "+819000005678";
	const say = (set: Partial<typeof NO_EVIDENCE>) => ({ ...NO_EVIDENCE, ...set });
	assert.equal(isOwnBooking(booking, NO_EVIDENCE, own), false, "番号だけでは足りない");
	assert.equal(isOwnBooking(booking, say({ serviceDate: "2027-01-09" }), own), true);
	assert.equal(isOwnBooking(booking, say({ guestName: "サトウ" }), own), true);
	assert.equal(isOwnBooking(booking, say({ minutes: [420, 1140] }), own), true);
	assert.equal(isOwnBooking(booking, say({ serviceDate: "2027-01-10", guestName: "サトウ" }), own), false);
	assert.equal(isOwnBooking(booking, say({ serviceDate: "2027-01-09", guestName: "サトウ" }), other), false);
	assert.equal(
		isOwnBooking(booking, say({ serviceDate: "2027-01-09", guestName: "サトウ", phoneE164: own }), other),
		true,
	);
	assert.equal(isOwnBooking(booking, say({ serviceDate: "2027-01-09", phoneE164: own }), null), false);
	// 月を言わない «9 日» は、番号が合っている人にだけ、ほかの月の 9 日とも合わせる
	const ninth = { serviceDate: "2026-12-09", isDayOnly: true };
	assert.equal(isOwnBooking(booking, say(ninth), own), true);
	assert.equal(isOwnBooking(booking, say({ ...ninth, isDayOnly: false }), own), false);
	assert.equal(isOwnBooking(booking, say({ ...ninth, guestName: "サトウ", phoneE164: own }), other), false);
	assert.equal(isOwnBooking(booking, say({ code: "a1b2" }), null), true);
	assert.equal(isOwnBooking(booking, say({ code: "A1B3" }), own), false);
});

test("同じ人・同じ時刻の二重を見つける", () => {
	const visit = { storeId: "s", guestPhoneE164: "+819000001234", serviceDate: "2027-01-09", minute: 1140 };
	const row = { ...BOOKING, id: "r1" };
	assert.equal(findSameVisit([row], visit)?.kind, "same_time");
	assert.equal(findSameVisit([{ ...row, minute: 1200 }], visit)?.kind, "same_day");
	assert.equal(findSameVisit([{ ...row, serviceDate: "2027-01-10" }], visit), null);
	assert.equal(findSameVisit([{ ...row, guestPhoneE164: "+819000005678" }], visit), null);
	assert.notEqual(sameVisitKey("s", "+81900", "2027-01-09", 1140), sameVisitKey("t", "+81900", "2027-01-09", 1140));
	assert.equal(voiceIdempotencyKey("c", "r"), "voice:c:r");
});

test("代わりの枠は最大 3 つ。頼まれた日の前後が先", () => {
	const asked = { serviceDate: "2027-01-09", minute: 1140, seatTypeId: null };
	const at = (serviceDate: string, minute: number) => ({ serviceDate, minute, seatTypeId: null });
	const open = [
		at("2027-01-08", 1140),
		at("2027-01-09", 1020),
		at("2027-01-09", 1200),
		at("2027-01-09", 1230),
		at("2027-01-10", 1140),
	];
	assert.deepEqual(pickAlternatives(asked, open), [
		at("2027-01-09", 1020),
		at("2027-01-09", 1200),
		at("2027-01-08", 1140),
	]);
	assert.deepEqual(pickAlternatives(asked, []), []);
});
