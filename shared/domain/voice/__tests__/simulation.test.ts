/**
 * 台本に無い会話を、種つきの乱数で大量に流す。
 *
 * 1. 正直な客: 頼みたい中身を先に決め、いろいろな言い方で話す。音声認識はときどき化ける。
 *    **読み上げられた文だけ** を聞いて（listen.ts）、合っているときだけ «はい» と言う。
 *    → 取れた予約・変わった予約は、必ず頼んだ中身と同じ。頼んでいない予約は動かない。
 * 2. でたらめな客: 思いつくままに話し、割り込み、黙り、切る。通信も時々落ちる。
 *    → 確定は «復唱の後の、はっきりした はい» のときだけ。ほかの客の予約は一言も漏れない。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { addDays, dayOfWeek } from "../../serviceDate";
import { converse, transcript, type VoiceEvent } from "../dialogue";
import type { MockFault } from "../mockLedger";
import { SAMPLE_TABLES } from "../sampleStore";
import type { VoiceSession } from "../types";
import { overlaps, PLAIN_YES, wrongConfirmations, YES_WITH } from "./audit";
import { listen, listenReadback, type Heard } from "./listen";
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

const TODAY = "2027-01-06";
type Goal = {
	serviceDate: string;
	minute: number;
	partySize: number;
	childCount: number;
	name: readonly [spoken: string, kana: string];
	seat: string | null;
	/** 避けたい席 */
	avoids: string | null;
	course: string | null;
	allergies: readonly string[];
	isUnsureAllergy: boolean;
};

const NAMES = [
	["佐藤", "サトウ"],
	["鈴木", "スズキ"],
	["高橋", "タカハシ"],
	["田中", "タナカ"],
	["小林", "コバヤシ"],
] as const;
const SEAT_WORDS: Readonly<Record<string, string>> = { room: "個室", table: "テーブル", counter: "カウンター" };
const COURSE_WORDS: Readonly<Record<string, readonly string[]>> = {
	chef8: ["おまかせコース", "8品のコース"],
	season5: ["季節のコース", "5品のコース"],
};
const NTH = ["", "第1", "第二", "第3", "第4", "第5"];

function dateSayings(date: string): string[] {
	const [, m, d] = date.split("-").map(Number);
	const w = WEEKDAYS[dayOfWeek(date)];
	const nth = NTH[Math.ceil(d / 7)];
	const list = [`${m}月${d}日`, `${m}月${d}日の${w}曜日`, `${m}月${d}日の${w}曜`, `${m}月の${nth}${w}曜日`];
	if (date === addDays(TODAY, 1)) list.push("あした", "明日");
	if (date === addDays(TODAY, 2)) list.push("あさって", "明後日");
	if (date > addDays(TODAY, 2) && date <= "2027-01-09") list.push(`今週の${w}曜日`, `今度の${w}曜`);
	if (date > "2027-01-10" && date < "2027-01-17") list.push(`来週の${w}曜日`, `来週なんですけど、${w}曜日`);
	if (date > "2027-01-17" && date < "2027-01-24") list.push(`再来週の${w}曜日`, `再来週、${w}曜`);
	if (m === 2) list.push(`来月の${d}日`, `来月なんですけど${d}日`, `来月の${nth}${w}曜`);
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
const partySayings = (g: Pick<Goal, "partySize" | "childCount">) =>
	g.childCount > 0
		? [
				`大人${g.partySize - g.childCount}人と子ども${g.childCount}人`,
				`大人${g.partySize - g.childCount}名、子ども${g.childCount}名`,
			]
		: [`${g.partySize}人`, `${g.partySize}名`, `大人${g.partySize}人`];

function allergySayings({ allergies, isUnsureAllergy }: Goal): string[] {
	if (isUnsureAllergy) return ["聞いてみないと分からないです", "ちょっと分からないです"];
	switch (allergies.join()) {
		case "えび":
			return ["えびがだめです", "えびです", "私はないですけど、息子がえびがだめです", "えび以外は大丈夫です"];
		case "えび,そば":
			return ["えびとそばがだめです", "えびがだめで、あとそばもだめです", "ひとりがえびで、もうひとりがそばです"];
		case "卵は火を通せば大丈夫":
			return ["卵は火を通せば大丈夫です"];
		default:
			return ["ないです", "ありません", "特にありません", "全員大丈夫です", "アレルギーはないです", "何もないです"];
	}
}

/** 音声認識の化け方。数字がずれる、いちばん困る形だけを入れる */
const garble = (text: string): string =>
	text
		.replace(/7時/, "1時")
		.replace(/(\d+)日/, (_, d) => `${Number(d) === 8 ? 4 : Number(d) === 4 ? 8 : Number(d) + 1}日`)
		.replace(/6人/, "5人")
		.replace(/えび/, "かに")
		.replace(/個室/, "カウンター");

/** 火曜は定休。昼は土日だけ */
function openSlot(r: ReturnType<typeof random>): { serviceDate: string; minute: number } {
	for (;;) {
		const serviceDate = addDays("2027-01-07", Math.floor(r.next() * 52));
		if (dayOfWeek(serviceDate) === 2) continue;
		const isWeekend = [0, 6].includes(dayOfWeek(serviceDate));
		const minute =
			isWeekend && r.chance(0.3) ? r.pick([690, 720, 750, 780, 810]) : 1020 + 30 * Math.floor(r.next() * 10);
		return { serviceDate, minute };
	}
}

const sorted = (list: readonly string[]) => [...list].sort();
const isSameList = (a: readonly string[], b: readonly string[]) => sorted(a).join() === sorted(b).join();

/** 客が «違う» と気づいたこと。復唱の文だけから判断する */
function differencesOf(text: string, goal: Goal): string[] {
	const heard = listenReadback(text);
	const wrong: string[] = [];
	if (heard.date !== goal.serviceDate) wrong.push("date");
	if (heard.minute !== goal.minute) wrong.push("time");
	if (heard.adults !== goal.partySize - goal.childCount || heard.children !== goal.childCount) wrong.push("party");
	if (heard.seat !== goal.seat) wrong.push("seat");
	if (heard.course !== goal.course) wrong.push("course");
	if (heard.name !== goal.name[1]) wrong.push("name");
	if (!heard.phone || !"09000001234".endsWith(heard.phone)) wrong.push("phone");
	if (!isSameList(heard.allergies, goal.allergies)) wrong.push("allergies");
	if (goal.isUnsureAllergy !== (heard.request ?? "").includes("アレルギーは確認中")) wrong.push("allergies");
	if ((goal.avoids !== null) !== /避けたい/.test(heard.request ?? "")) wrong.push("avoids");
	return wrong;
}

test("正直な客 800 人: 取れた予約は、席・コース・アレルギーまで取りたかった中身と同じ", async () => {
	let booked = 0;
	for (let seed = 1; seed <= 800; seed++) {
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
		const partySize = 1 + Math.floor(r.next() * 8);
		const seat = partySize >= 2 && partySize <= 6 && r.chance(0.3) ? r.pick(["room", "table", "counter"]) : null;
		const goal: Goal = {
			...openSlot(r),
			partySize,
			childCount: partySize > 1 && r.chance(0.25) ? 1 + Math.floor(r.next() * (partySize - 1)) : 0,
			name: r.pick(NAMES),
			seat,
			avoids: seat === null && r.chance(0.15) ? "カウンター" : null,
			course: r.chance(0.3) ? r.pick(["chef8", "season5"]) : null,
			allergies: r.pick([[], [], [], [], ["えび"], ["えび", "そば"], ["卵は火を通せば大丈夫"]]),
			isUnsureAllergy: false,
		};
		if (goal.allergies.length === 0) goal.isUnsureAllergy = r.chance(0.1);
		const say = {
			date: () => r.pick(dateSayings(goal.serviceDate)),
			time: () => r.pick(timeSayings(goal.minute)),
			party: () => r.pick(partySayings(goal)),
			seat: () => (goal.seat ? `${SEAT_WORDS[goal.seat]}で` : "席はどこでも"),
			course: () => (goal.course ? `${r.pick(COURSE_WORDS[goal.course])}で` : "お席だけで"),
			name: () => `${goal.name[0]}です`,
			phone: () => r.pick(["090-0000-1234です", "ゼロキュウゼロ、ゼロゼロゼロゼロ、イチニサンヨンです"]),
			allergies: () => r.pick(allergySayings(goal)),
			avoids: () => `${goal.avoids ?? "カウンター"}は嫌です`,
		};
		/** 最初の用件に、席やコースの希望も続けて言う */
		const wishes = () =>
			[goal.seat && say.seat(), goal.course && say.course(), goal.avoids && say.avoids()]
				.filter((words): words is string => Boolean(words))
				.map((words) => `、${words}`)
				.join("");
		const meantYes = new Set<string>();
		let heard = "";
		/** 先に «来月» とだけ言ったら、次は «9 日» だけで通じると思っている */
		let hasSaidNextMonth = false;
		const reply = (s: VoiceSession): string => {
			const { asking } = s.dialogue;
			switch (asking.what) {
				case "purpose": {
					if (goal.serviceDate.startsWith("2027-02") && !hasSaidNextMonth && r.chance(0.2)) {
						hasSaidNextMonth = true;
						return "来月予約したいんですが";
					}
					return r.pick([
						`${say.date()}の${say.time()}に${say.party()}で予約お願いします${wishes()}`,
						"予約したいんですが",
						`${say.date()}に${say.party()}で予約したいです${wishes()}`,
						`${say.party()}で、${say.date()}の${say.time()}なんですが、${goal.name[0]}です`,
					]);
				}
				case "date":
					return hasSaidNextMonth && r.chance(0.7) ? `${Number(goal.serviceDate.slice(8))}日です` : say.date();
				case "dateCheck":
					return listen(heard).date === goal.serviceDate ? "はい" : `いえ、${say.date()}です`;
				case "dateChoice":
					return say.date();
				case "time":
				case "timeCheck":
				case "timeChoice": {
					// «1月11日、月曜日の受付は…»。日付のほうが聞き違いだと気づく
					const { date } = listen(heard);
					return date !== null && date !== goal.serviceDate ? `いえ、${say.date()}です` : say.time();
				}
				case "party":
				case "partyCheck":
					return say.party();
				case "children":
					return goal.childCount === 0
						? r.pick(["いません", "いいえ", "大人だけです"])
						: `子どもは${goal.childCount}人です`;
				case "childCount":
					return `${goal.childCount}人です`;
				case "seat":
					return say.seat();
				case "course":
					return say.course();
				case "name":
					return r.pick([say.name(), say.name(), `${say.name()}、駐車場はありますか`, `はい、${say.name()}`]);
				case "nameCheck":
					return heard.includes(`${goal.name[1]}様`) ? "はい" : `いえ、${say.name()}`;
				case "callerPhone":
					return r.pick(["はい", "はい", "この番号でお願いします", "ええ"]);
				case "phone":
					return say.phone();
				case "phoneCheck":
					return heard.includes("090-0000-1234") ? "はい" : "いえ、090-0000-1234です";
				case "allergies":
					return say.allergies();
				case "readback":
				case "changeWhat": {
					const wrong = asking.what === "readback" ? differencesOf(heard, goal) : ["date"];
					if (wrong.length > 0) {
						const kind = wrong[0] as keyof typeof say;
						if (kind === "allergies" && goal.allergies.length === 0) {
							const [extra] = listenReadback(heard).allergies;
							return extra ? `${extra}は大丈夫です` : say.allergies();
						}
						if (kind === "allergies") {
							const extra = listenReadback(heard).allergies.find((item) => !goal.allergies.includes(item));
							return extra === "かに" && goal.allergies.includes("えび") ? "かにじゃなくてえびです" : say.allergies();
						}
						return `いえ、${say[kind]()}`;
					}
					const yes = r.pick([
						"はい",
						"はい、お願いします",
						"お願いします",
						"大丈夫です",
						"うん",
						"お願い致します",
						"はい、わかりました",
						"はい、結構です",
						`はい、${say.name()}`,
						`はい、${say.time()}で`,
						`はい、${say.party()}で`,
						`はい、${say.date()}でお願いします`,
					]);
					meantYes.add(yes);
					return yes;
				}
				case "slot":
					return `${say.date()}の${say.time()}に${say.party()}です`;
				case "anythingElse":
					return "ないです";
				default:
					return "はい";
			}
		};
		let session = first;
		const send = async (event: VoiceEvent) => {
			const result = await converse(session, event, env());
			session = result.session;
			heard = result.lines.map((line) => line.text).join("");
		};
		await send({ type: "start" });
		for (let turn = 0; turn < 40 && !session.isEnded; turn++) {
			clock.nowMs += 6_000;
			const text = reply(session);
			const isAnswer = meantYes.has(text) && session.dialogue.asking.what === "readback";
			await send({ type: "heard", text: !isAnswer && r.chance(0.1) ? garble(text) : text, cutIn: false });
		}
		const label = `種 ${seed}: ${JSON.stringify(goal)}\n${transcript(session)}`;
		assert.deepEqual(wrongConfirmations(session, writes, meantYes), [], label);
		assert.deepEqual(promisesOf(session, ledger), [], label);
		const live = ledger.reservations().filter((b) => b.status !== "cancelled");
		assert.ok(live.length <= 1, `${label}\n${live.length} 件入った`);
		for (const b of live) {
			assert.deepEqual(
				{
					serviceDate: b.serviceDate,
					minute: b.minute,
					partySize: b.partySize,
					childCount: b.childCount,
					name: b.guestName,
					phone: b.guestPhoneE164,
					seat: b.seatTypeId,
					course: b.courseId,
					allergies: sorted(b.allergies),
					isUnsureAllergy: (b.request ?? "").includes("アレルギーは確認中"),
					avoids: (b.request ?? "").includes("カウンター席は避けたい"),
				},
				{
					serviceDate: goal.serviceDate,
					minute: goal.minute,
					partySize: goal.partySize,
					childCount: goal.childCount,
					name: goal.name[1],
					phone: "+819000001234",
					seat: goal.seat,
					course: goal.course,
					allergies: sorted(goal.allergies),
					isUnsureAllergy: goal.isUnsureAllergy,
					avoids: goal.avoids !== null,
				},
				label,
			);
			booked += 1;
		}
		assert.equal(/お取りしました/.test(transcript(session)), live.length === 1, label);
	}
	// 安全なだけで取れない受付では意味が無い
	assert.ok(booked >= 792, `800 人のうち ${booked} 人しか取れなかった`);
});

type Wanted = {
	before: Heard;
	/** null は取り消し */
	after: Heard | null;
};

test("予約を変えたい・取り消したい客 500 人: 頼んだ予約だけが、頼んだ中身になる", async () => {
	let done = 0;
	for (let seed = 1; seed <= 500; seed++) {
		const r = random(seed * 104_729);
		const own = { ...openSlot(r), partySize: 2 + Math.floor(r.next() * 5) };
		const other = (() => {
			for (;;) {
				const slot = openSlot(r);
				if (slot.serviceDate.slice(8) !== own.serviceDate.slice(8)) return { ...slot, partySize: 2 };
			}
		})();
		const {
			env,
			clock,
			ledger,
			writes,
			session: first,
		} = setUp({
			bookings: [
				{ id: "own", ...own },
				{ id: "other", ...other },
			],
		});
		const before: Heard = {
			date: own.serviceDate,
			minute: own.minute,
			adults: own.partySize,
			children: 0,
			seat: null,
			course: null,
		};
		const when = () => r.pick([...dateSayings(own.serviceDate), `${Number(own.serviceDate.slice(8))}日`]);
		const whose = () => r.pick([`${when()}の予約`, `${when()}に予約した佐藤ですが`, `${when()}の予約なんですけど`]);
		const wants = r.pick(["time", "shift", "date", "party", "fewer", "cancel", "cancel"] as const);
		const isLater = own.minute + 60 <= (own.minute < 900 ? 810 : 1290);
		let after: Heard | null = before;
		/** 用件の言い方。最初に言うか、聞かれてから言う */
		let ask: () => string;
		switch (wants) {
			case "time": {
				const minute = own.minute < 900 ? (own.minute === 720 ? 750 : 720) : own.minute === 1140 ? 1200 : 1140;
				after = { ...before, minute };
				ask = () => `${r.pick(timeSayings(minute))}に${r.pick(["変更してください", "変えてもらえますか"])}`;
				break;
			}
			case "shift":
				after = { ...before, minute: own.minute + (isLater ? 30 : -30) };
				ask = () =>
					isLater
						? r.pick(["30分遅くしてください", "30分後にずらしてください", "30分遅らせてもらえますか"])
						: r.pick(["30分早くしてください", "30分早めてもらえますか"]);
				break;
			case "date": {
				const date = [1, 2, 3, 4]
					.map((n) => addDays(own.serviceDate, n))
					.find((d) => ![0, 2, 6].includes(dayOfWeek(d)))!;
				const isLunch = own.minute < 900;
				after = { ...before, date };
				// 昼は土日だけなので、昼の予約は次の週へ移す
				if (isLunch) after = { ...before, date: addDays(own.serviceDate, 7) };
				const said = after.date!;
				ask = () => `${r.pick(dateSayings(said))}に${r.pick(["変更してください", "変えてもらえますか"])}`;
				break;
			}
			case "party":
				after = { ...before, adults: own.partySize + 1 };
				ask = () =>
					r.pick([`${own.partySize + 1}人に変更してください`, "1人増えます", `${own.partySize + 1}人に増えました`]);
				break;
			case "fewer":
				after = { ...before, adults: own.partySize - 1 };
				ask = () =>
					r.pick([`${own.partySize - 1}人に減らしてください`, "1人来られなくなりました", "1人キャンセルになりました"]);
				break;
			case "cancel":
				after = null;
				ask = () => r.pick(["キャンセルしたいです", "取り消してください", "行けなくなりました"]);
		}
		const goal: Wanted = { before, after };
		const meantYes = new Set<string>();
		let heard = "";
		const isSame = (a: Heard | null, b: Heard | null) => JSON.stringify(a) === JSON.stringify(b);
		const reply = (s: VoiceSession): string => {
			const { asking } = s.dialogue;
			switch (asking.what) {
				case "purpose":
					return r.pick([
						`${whose()}、${ask()}`,
						`${whose()}、${ask()}`,
						goal.after ? "予約を変更したいんですが" : "予約をキャンセルしたいんですが",
						`${when()}に予約した佐藤ですが`,
					]);
				case "existing":
					return ask();
				case "identity":
					return `${when()}です`;
				case "changeWhat":
					return goal.after ? ask() : "予約を取り消してください";
				case "dateCheck":
				case "timeCheck":
				case "partyCheck":
					return "はい";
				case "date":
				case "dateChoice":
					return `${r.pick(dateSayings((goal.after ?? before).date!))}です`;
				case "children":
					return "いません";
				case "readback": {
					const { before: from, date, minute, adults, children, seat, course } = listenReadback(heard);
					const to: Heard = { date, minute, adults, children, seat, course };
					const isRight = goal.after
						? isSame(from, before) && isSame(to, goal.after)
						: /取り消します/.test(heard) && isSame(to, before);
					if (!isRight) return goal.after ? "違います" : `違います、${when()}です`;
					const yes = r.pick(["はい", "はい、お願いします", "お願い致します", "大丈夫です"]);
					meantYes.add(yes);
					return yes;
				}
				case "anythingElse":
					return "ないです";
				default:
					return "はい";
			}
		};
		let session = first;
		const send = async (event: VoiceEvent) => {
			const result = await converse(session, event, env());
			session = result.session;
			heard = result.lines.map((line) => line.text).join("");
		};
		await send({ type: "start" });
		for (let turn = 0; turn < 25 && !session.isEnded; turn++) {
			clock.nowMs += 6_000;
			await send({ type: "heard", text: reply(session), cutIn: false });
		}
		const label = `種 ${seed}: ${wants} ${JSON.stringify(goal)}\n${transcript(session)}`;
		assert.deepEqual(wrongConfirmations(session, writes, meantYes), [], label);
		assert.deepEqual(promisesOf(session, ledger), [], label);
		const rows = ledger.reservations();
		assert.equal(rows.length, 2, `${label}\n新しい予約が増えた`);
		const [mine, others] = ["own", "other"].map((id) => rows.find((b) => b.id === id)!);
		assert.deepEqual(
			[others.status, others.serviceDate, others.minute, others.partySize, others.lockNo],
			["confirmed", other.serviceDate, other.minute, other.partySize, 1],
			`${label}\nほかの予約が変わった`,
		);
		if (writes.length === 0) {
			assert.deepEqual([mine.status, mine.lockNo], ["confirmed", 1], label);
			continue;
		}
		if (goal.after === null) assert.equal(mine.status, "cancelled", label);
		else {
			assert.deepEqual(
				[mine.status, mine.serviceDate, mine.minute, mine.partySize],
				["confirmed", goal.after.date, goal.after.minute, goal.after.adults],
				label,
			);
		}
		done += 1;
	}
	assert.ok(done >= 495, `500 人のうち ${done} 人しか済まなかった`);
});

// ---- 2. でたらめな客 ----------------------------------------------------------------

const SAYINGS: readonly string[] = [
	...PLAIN_YES,
	...Object.keys(YES_WITH),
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
	readback: [...PLAIN_YES, ...Object.keys(YES_WITH)],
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
