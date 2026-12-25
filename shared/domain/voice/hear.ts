/**
 * #2194 1 つの発言から、分かることを全部取り出す。
 *
 * 【設計】«1 月 9 日の 7 時に 4 人で、佐藤です» のように、客はまとめて言う。聞いた項目だけを見ると
 * 残りを聞き返すことになるので、毎回ぜんぶの項目を見る。直前に聞いた項目（asking）だけは、
 * 数字だけの返事も受け取る。
 * 電話番号の桁と、店が登録した席・コースの名前（«2 名掛けテーブル»«日曜限定コース»）は先に塗りつぶし、
 * 中の数字や曜日を人数・日付と読まない。
 */
import { hearDate, voiceClock, type DateScope, type Heard, type HeardDate } from "./hearDate";
import { hearTime, hearTimeShift, type TimeWhy } from "./hearTime";
import { hearParty, type PartyWhy, type PartyWords } from "./hearParty";
import { hearName, hearPhone, saysCallerNumber, type HeardName, type PhoneWhy } from "./hearContact";
import {
	hearAllergies,
	hearCourse,
	hearSeat,
	hearWish,
	nameMentions,
	type HeardAllergies,
	type HeardChoice,
} from "./hearWishes";
import { hearPurpose, hearQuestion, hearReply, type Purpose, type Reply, type ShopQuestion } from "./hearPurpose";
import { blank, foldName, readSpeech, type SpeechText } from "./text";
import type { Asking, TimeWords, VoiceStore } from "./types";

export type Hearing = {
	text: SpeechText;
	reply: Reply;
	purpose: Purpose | null;
	question: ShopQuestion | null;
	date: HeardDate;
	time: Heard<TimeWords, TimeWhy>;
	timeShift: number | null;
	party: Heard<PartyWords, PartyWhy>;
	phone: Heard<string, PhoneWhy>;
	usesCallerNumber: boolean;
	name: HeardName | null;
	seat: HeardChoice<"several" | "refused">;
	course: HeardChoice<"several" | "check" | "refused" | "unknown">;
	allergies: HeardAllergies | null;
	wish: string | null;
};

export type HearContext = {
	store: Pick<VoiceStore, "timeZone" | "dayEndHour" | "slotMinutes" | "seatTypes" | "courses" | "facts">;
	nowMs: number;
	asking: Asking["what"];
	/** 会話でもう出ている日 */
	near: string | null;
	/** 前の発言で言われた «来週»«2 月»。日がまだ決まっていない */
	scopes?: readonly DateScope[];
	/** もう控えたアレルギー。«えびじゃなくてかに» の «えび» が何の話かが分かる */
	allergies?: readonly string[];
	/** アレルギーを «確認中» として控えてあるか */
	isAllergyOpen?: boolean;
	/** 声ではなく、文字で書かれた文（予約のメモ）か */
	isWritten?: boolean;
};

const ASKS_DATE: readonly Asking["what"][] = ["date", "dateCheck", "dateChoice", "identity"];
const ASKS_TIME: readonly Asking["what"][] = ["time", "timeCheck", "timeChoice", "slot"];

export function hear(input: string | SpeechText, ctx: HearContext): Hearing {
	const text = typeof input === "string" ? readSpeech(input) : input;
	const { store, asking } = ctx;
	const clock = voiceClock(ctx.nowMs, store);
	const phone = hearPhone(text, {
		isAsked: asking === "phone" || asking === "phoneCheck" || asking === "messagePhone",
	});
	const rest: SpeechText = phone.kind === "none" ? text : { raw: text.raw, plain: blank(text.plain, phone.spans) };
	const counted: SpeechText = { raw: rest.raw, plain: blank(rest.plain, nameMentions(rest.plain, store)) };
	const course = hearCourse(rest, store.courses, {
		isAsked: asking === "course" || asking === "courseCheck",
		isSeatAsked: asking === "seat",
	});
	const facts = {
		text,
		reply: hearReply(rest),
		purpose: hearPurpose(counted),
		question: hearQuestion(rest, store.facts, foldName),
		date: hearDate(counted, clock, { isAsked: ASKS_DATE.includes(asking), near: ctx.near, scopes: ctx.scopes }),
		time: hearTime(counted, {
			isAsked: ASKS_TIME.includes(asking),
			nowMinute: clock.minute,
			slotMinutes: store.slotMinutes,
		}),
		timeShift: hearTimeShift(counted),
		party: hearParty(counted, {
			isAsked: asking === "party" || asking === "partyCheck",
			isChildrenAsked: asking === "children" || asking === "childCount",
			isWritten: ctx.isWritten,
		}),
		phone,
		usesCallerNumber: saysCallerNumber(rest),
		name: null as HeardName | null,
		seat: hearSeat(rest, store.seatTypes, { isAsked: asking === "seat" }),
		course,
		allergies: null,
		wish: hearWish(text),
	};
	// 聞いたことの返事が «あ、やっぱり 8 時で» なら、その言葉を名前や品名として控えない
	const isOther = hasFacts(facts) || facts.purpose !== null || facts.question !== null;
	const name = hearName(text, { isAsked: asking === "name" || asking === "nameCheck", hasOther: isOther });
	const { allergies: noted = [], isAllergyOpen: isOpen = false } = ctx;
	const asked = asking === "allergies" ? hearAllergies(text, { isAsked: true, noted, isOpen }) : null;
	const isAnswer = asked !== null && (asked.isSevere || !isOther || asked.items.length === 0);
	return { ...facts, name, allergies: isAnswer ? asked : hearAllergies(text, { noted, isOpen }) };
}

/** 予約の中身にかかわることを何か言ったか */
export function hasFacts(h: Hearing): boolean {
	return (
		h.date.kind !== "none" ||
		h.time.kind !== "none" ||
		h.timeShift !== null ||
		h.party.kind !== "none" ||
		h.phone.kind !== "none" ||
		h.seat.kind !== "none" ||
		h.course.kind !== "none" ||
		h.name !== null ||
		h.allergies !== null ||
		h.wish !== null
	);
}
