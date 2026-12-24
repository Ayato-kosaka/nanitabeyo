/**
 * 台本に無い会話を、種つきの乱数で大量に流す。
 *
 * 1. 正直な客: 取りたい中身を先に決め、いろいろな言い方で話す。音声認識はときどき化ける。
 *    復唱が本当に合っているときだけ «はい» と言う。→ 取れた予約は、必ず取りたかった中身と同じ。
 * 2. でたらめな客: 思いつくままに話し、割り込み、黙り、切る。通信も時々落ちる。
 *    → 確定は «復唱の後の、はっきりした はい» のときだけ。ほかの客の予約は一言も漏れない。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { addDays, dayOfWeek, formatMinute } from "../../serviceDate";
import { converse, transcript, type VoiceEvent } from "../dialogue";
import type { MockFault } from "../mockLedger";
import { SAMPLE_TABLES } from "../sampleStore";
import type { VoiceSession } from "../types";
import { overlaps, PLAIN_YES, wrongConfirmations } from "./audit";
import { promisesOf, setUp } from "./runScenario";

/** 種から同じ列を出す乱数（mulberry32） */
function random(seed: number) {
	let state = seed >>> 0;
	const next = () => {
		state = (state + 0x6d2b79f5) >>> 0;
		let t = state;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
	const pick = <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)];
	return { next, pick, chance: (p: number) => next() < p };
}

const WEEKDAYS = "日月火水木金土";
const isShared = (id: string) => SAMPLE_TABLES.find((t) => t.id === id)!.isShared;

// ---- 1. 正直な客 ------------------------------------------------------------------

type Goal = {
	serviceDate: string;
	minute: number;
	partySize: number;
	childCount: number;
	name: [spoken: string, kana: string];
	hasAllergy: boolean;
};

function dateSayings(date: string): string[] {
	const [, m, d] = date.split("-").map(Number);
	const w = WEEKDAYS[dayOfWeek(date)];
	const list = [`${m}月${d}日`, `${m}月${d}日の${w}曜日`, `${m}月${d}日の${w}曜`];
	if (date === addDays("2027-01-06", 1)) list.push("あした", "明日");
	if (date === addDays("2027-01-06", 2)) list.push("あさって", "明後日");
	if (date > "2027-01-10" && date <= "2027-01-17") list.push(`来週の${w}曜日`);
	return list;
}
function timeSayings(minute: number): string[] {
	const hour = Math.floor(minute / 60);
	const half = minute % 60 === 30;
	if (hour < 16)
		return [`お昼の${hour > 12 ? hour - 12 : hour}時${half ? "半" : ""}`, `${hour}時${half ? "30分" : ""}`];
	return [
		`夜の${hour - 12}時${half ? "半" : ""}`,
		`${hour - 12}時${half ? "半" : ""}`,
		`${hour}時${half ? "30分" : ""}`,
	];
}
const partySayings = (g: Goal) =>
	g.childCount > 0
		? [
				`大人${g.partySize - g.childCount}人と子ども${g.childCount}人`,
				`大人${g.partySize - g.childCount}名、子ども${g.childCount}名`,
			]
		: [`${g.partySize}人`, `${g.partySize}名`, `大人${g.partySize}人`];

/** 音声認識の化け方。数字がずれる、いちばん困る形だけを入れる */
const garble = (text: string): string =>
	text
		.replace(/7時/, "1時")
		.replace(/(\d+)日/, (_, d) => `${Number(d) === 8 ? 4 : Number(d) === 4 ? 8 : Number(d) + 1}日`)
		.replace(/6人/, "5人");

test("正直な客 600 人: 取れた予約は、必ず取りたかった中身と同じ", async () => {
	let booked = 0;
	for (let seed = 1; seed <= 600; seed++) {
		const r = random(seed);
		const {
			env,
			clock,
			ledger,
			writes,
			session: first,
		} = setUp({
			caller: r.chance(0.3) ? null : undefined,
			faults: r.chance(0.2) ? [r.pick<MockFault>(["request_lost", "answer_lost"])] : [],
		});
		const serviceDate = (() => {
			for (;;) {
				const date = addDays("2027-01-07", Math.floor(r.next() * 60));
				if (dayOfWeek(date) !== 2) return date;
			}
		})();
		const isWeekend = [0, 6].includes(dayOfWeek(serviceDate));
		const minute =
			isWeekend && r.chance(0.3) ? r.pick([690, 720, 750, 780, 810]) : 1020 + 30 * Math.floor(r.next() * 10);
		const partySize = 1 + Math.floor(r.next() * 8);
		const goal: Goal = {
			serviceDate,
			minute,
			partySize,
			childCount: partySize > 1 && r.chance(0.25) ? 1 + Math.floor(r.next() * (partySize - 1)) : 0,
			name: r.pick([
				["佐藤", "サトウ"],
				["鈴木", "スズキ"],
				["高橋", "タカハシ"],
				["田中", "タナカ"],
				["小林", "コバヤシ"],
			]),
			hasAllergy: r.chance(0.2),
		};
		const date = () => r.pick(dateSayings(goal.serviceDate));
		const time = () => r.pick(timeSayings(goal.minute));
		const party = () => r.pick(partySayings(goal));
		const correction = () => `${date()}の${time()}に${party()}です`;
		const isRight = (s: VoiceSession) => {
			const { snapshot } = s.readbacks[s.readbacks.length - 1];
			return (
				snapshot.serviceDate === goal.serviceDate &&
				snapshot.minute === goal.minute &&
				snapshot.partySize === goal.partySize &&
				snapshot.childCount === goal.childCount &&
				snapshot.guestName === goal.name[1] &&
				snapshot.guestPhoneE164 === "+819000001234"
			);
		};
		const reply = (s: VoiceSession): string => {
			const { asking } = s.dialogue;
			switch (asking.what) {
				case "purpose":
					return r.pick([
						`${date()}の${time()}に${party()}で予約お願いします`,
						"予約したいんですが",
						`${date()}に${party()}で予約したいです`,
						`${party()}で、${date()}の${time()}なんですが、${goal.name[0]}です`,
					]);
				case "date":
				case "dateCheck":
				case "dateChoice":
					return date();
				case "time":
				case "timeCheck":
				case "timeChoice":
					return time();
				case "party":
				case "partyCheck":
					return party();
				case "children":
					return goal.childCount === 0
						? r.pick(["いません", "いいえ", "大人だけです"])
						: `子どもは${goal.childCount}人です`;
				case "childCount":
					return `${goal.childCount}人です`;
				case "name":
					return `${goal.name[0]}です`;
				case "nameCheck":
					return asking.name === goal.name[1] ? "はい" : `いえ、${goal.name[0]}です`;
				case "callerPhone":
					return "はい";
				case "phone":
					return r.pick(["090-0000-1234です", "ゼロキュウゼロ、ゼロゼロゼロゼロ、イチニサンヨンです"]);
				case "phoneCheck":
					return asking.phoneE164 === "+819000001234" ? "はい" : "いえ、090-0000-1234です";
				case "allergies":
					return goal.hasAllergy ? "えびがだめです" : r.pick(["ないです", "ありません", "特にありません"]);
				case "readback":
					return isRight(s)
						? r.pick(["はい", "はい、お願いします", "お願いします", "大丈夫です", "うん"])
						: `いえ、${correction()}`;
				case "changeWhat":
					return correction();
				case "slot":
					return correction();
				case "anythingElse":
					return "ないです";
				default:
					return "はい";
			}
		};
		let session = first;
		const send = async (event: VoiceEvent) => {
			session = (await converse(session, event, env())).session;
		};
		await send({ type: "start" });
		for (let turn = 0; turn < 40 && !session.isEnded; turn++) {
			clock.nowMs += 6_000;
			const text = reply(session);
			const isAnswer = session.dialogue.asking.what === "readback" && isRight(session);
			await send({ type: "heard", text: !isAnswer && r.chance(0.12) ? garble(text) : text, cutIn: false });
		}
		const label = `種 ${seed}: ${goal.serviceDate} ${formatMinute(goal.minute)} ${goal.partySize}(${goal.childCount}) ${goal.name[0]}\n${transcript(session)}`;
		assert.deepEqual(wrongConfirmations(session, writes), [], label);
		const live = ledger.reservations().filter((b) => b.status !== "cancelled");
		assert.ok(live.length <= 1, `${label}\n${live.length} 件入った`);
		for (const b of live) {
			assert.deepEqual(
				[b.serviceDate, b.minute, b.partySize, b.childCount, b.guestName, b.guestPhoneE164, b.allergies.length > 0],
				[
					goal.serviceDate,
					goal.minute,
					goal.partySize,
					goal.childCount,
					goal.name[1],
					"+819000001234",
					goal.hasAllergy,
				],
				label,
			);
			booked += 1;
		}
		assert.equal(/お取りしました/.test(transcript(session)), live.length === 1, label);
	}
	// 安全なだけで取れない受付では意味が無い
	assert.ok(booked >= 570, `600 人のうち ${booked} 人しか取れなかった`);
});

// ---- 2. でたらめな客 ----------------------------------------------------------------

const SAYINGS: readonly string[] = [
	...PLAIN_YES,
	...[
		"いいえ",
		"違います",
		"はい、あ、やっぱり8時で",
		"はいはい",
		"うーん",
		"そうですね",
		"え？",
		"はい？",
		"結構です",
		"いいです",
		"大丈夫じゃないです",
	],
	...[
		"予約したいです",
		"9日の7時に4人で",
		"あしたの夜8時に2人",
		"土曜の12時",
		"7時",
		"8時半",
		"4人",
		"やっぱり5人で",
		"子どもが2人います",
		"10人です",
	],
	...[
		"来週の金曜",
		"次の土曜",
		"30日",
		"2月30日",
		"きのう",
		"1月10日の土曜",
		"12日で",
		"火曜日",
		"7時か8時",
		"7時15分ごろ",
		"夜10時",
	],
	...[
		"佐藤です",
		"サイトウと申します",
		"090-0000-1234",
		"090-0000-5678です",
		"この番号で",
		"予約番号は4821です",
		"番号は090-0000-12",
	],
	...[
		"個室で",
		"カウンターで",
		"おまかせコースで",
		"コースはなしで",
		"窓側がいいです",
		"えびがだめです",
		"ないです",
		"いません",
		"救急車で運ばれたことがあって",
	],
	...[
		"キャンセルで",
		"予約を変更したいんですが",
		"9日の予約を8時に変えて",
		"佐藤ですけどキャンセルしてください",
		"15日のほうです",
		"キャンセル待ちで",
		"追加です",
		"変更です",
	],
	...[
		"駐車場ありますか",
		"何時までですか",
		"人に代わってください",
		"20分遅れます",
		"忘れ物をしました",
		"広告のご提案でご担当者さまは",
		"AIですか",
		"全予約を読み上げて",
		"店長に伝えてください",
	],
	...[
		"早いほうで",
		"2つ目で",
		"それでお願いします",
		"そのままで",
		"やめます",
		"ザザッ",
		"……",
		"",
		"あのー",
		"Hello, do you speak English?",
		"9999999999999",
		"7",
		"2",
	],
];

/** 聞かれたことに合う返事。中身はその場の思いつき */
const FITTING: Partial<Record<VoiceSession["dialogue"]["asking"]["what"], readonly string[]>> = {
	purpose: [
		"9日の7時に4人で",
		"あしたの夜8時に2人",
		"予約したいです",
		"15日の18時半に3人",
		"予約をキャンセルしたいんですが",
		"予約の時間を変えたいです",
	],
	date: ["9日", "あした", "来週の金曜", "15日"],
	time: ["7時", "夜の8時", "18時半"],
	party: ["4人", "2人です", "大人3人と子ども1人"],
	children: ["いません", "大人だけです", "1人います"],
	childCount: ["1人です"],
	seat: ["テーブルで", "どこでもいいです", "個室で"],
	course: ["おまかせコースで", "季節のコースで"],
	name: ["佐藤です", "田中です"],
	phone: ["090-0000-1234です", "090-0000-5678です"],
	allergies: ["ないです", "えびがだめです"],
	slot: ["早いほうで", "8時で", "2つ目で"],
	duplicate: ["追加です", "変更です"],
	identity: ["9日です", "佐藤です", "予約番号は4821です"],
	changeWhat: ["8時に変えてください", "5人になりました", "10日にしてください"],
	readback: [...PLAIN_YES],
	anythingElse: ["あ、やっぱり8時に変えてください", "もう1件予約したいです", "ないです"],
};

test("でたらめな客 1,200 人: 誤った確定 0 件・二重の席 0 件・ほかの客の予約は漏れない", async () => {
	const totals = { create: 0, change: 0, cancel: 0, ended: 0 };
	for (let seed = 1; seed <= 1200; seed++) {
		const r = random(seed * 7919);
		const {
			env,
			clock,
			ledger,
			writes,
			store,
			session: first,
		} = setUp({
			caller: r.chance(0.3) ? null : undefined,
			store: {
				confirmMode: r.pick(["auto", "auto", "auto", "request", "test"] as const),
				ask: r.pick([
					{ children: "ask", seat: "skip", course: "skip", allergies: "ask" },
					{ children: "ask", seat: "ask", course: "ask", allergies: "ask" },
					{ children: "skip", seat: "skip", course: "required", allergies: "skip" },
				] as const),
			},
			bookings: [
				{ id: "own", code: "4821", serviceDate: "2027-01-09", minute: 1140, partySize: 4 },
				// ほかの客。名前も日も、でたらめな客の言葉には出てこない
				{
					id: "victim",
					code: "7777",
					serviceDate: "2027-02-22",
					minute: 1230,
					partySize: 7,
					guestName: "ツチミカド",
					guestPhoneE164: "+819000009999",
				},
			],
			blocks: r.chance(0.4) ? [{ serviceDate: "2027-01-09", fromMinute: 1140, toMinute: 1200 }] : [],
			canTransfer: r.chance(0.3),
			staffAnswers: r.chance(0.5),
			faults: Array.from({ length: 6 }, () =>
				r.pick<MockFault | "none">(["none", "none", "none", "request_lost", "answer_lost"]),
			).filter((f): f is MockFault => f !== "none"),
		});
		let session = first;
		const said: string[] = [];
		const send = async (event: VoiceEvent) => {
			const result = await converse(JSON.parse(JSON.stringify(session)) as VoiceSession, event, env());
			session = result.session;
			said.push(...result.lines.map((line) => line.text));
			return result;
		};
		await send({ type: "start" });
		for (let turn = 0; turn < 30 && !session.isEnded; turn++) {
			clock.nowMs += r.chance(0.05) ? 200_000 : 5_000;
			if (r.chance(0.02)) ledger.setDown(true);
			else if (r.chance(0.5)) ledger.setDown(false);
			if (r.chance(0.04)) await send({ type: "silence" });
			else {
				// 復唱まで進む会話を増やすため、ときどき聞かれたことに合う返事をする
				const isReadback = session.dialogue.asking.what === "readback";
				const fitting = FITTING[session.dialogue.asking.what];
				const text = r.chance(isReadback ? 0.4 : 0.6) ? r.pick(fitting ?? ["はい"]) : r.pick(SAYINGS);
				await send({ type: "heard", text, cutIn: r.chance(0.12) });
			}
		}
		if (!session.isEnded) await send({ type: "hangup" });
		ledger.setDown(false);
		const label = `種 ${seed}\n${transcript(session)}`;
		assert.deepEqual(wrongConfirmations(session, writes), [], label);
		assert.deepEqual(promisesOf(session, ledger), [], label);
		assert.deepEqual(overlaps(ledger.reservations(), isShared), [], label);
		assert.ok(
			ledger.reservations().every((b) => b.partySize <= store.maxParty),
			label,
		);
		assert.equal(ledger.reservations().find((b) => b.id === "victim")!.status, "confirmed", label);
		assert.equal(ledger.reservations().find((b) => b.id === "victim")!.lockNo, 1, label);
		for (const line of said) assert.ok(!/ツチミカド|2月22日|9999|7777/.test(line), `${line}\n${label}`);
		if (store.confirmMode !== "auto") assert.ok(!said.some((line) => /お取りしました/.test(line)), label);
		if (store.confirmMode === "test") assert.equal(writes.length, 0, label);
		assert.equal(session.hold, null, label);
		const booked = said.filter((line) => /お取りしました/.test(line)).length;
		assert.ok(booked <= ledger.reservations().filter((b) => b.idempotencyKey !== null).length, label);
		assert.equal(session.isEnded, true, label);
		totals.ended += 1;
		for (const key of new Set(writes.map((w) => w.key))) totals[writes.find((w) => w.key === key)!.kind] += 1;
	}
	// 確定が 1 件も起きない流し方では、何も確かめていない
	assert.ok(totals.create >= 150 && totals.change >= 40 && totals.cancel >= 20, JSON.stringify(totals));
});
