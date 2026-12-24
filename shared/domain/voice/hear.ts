/**
 * #2194 1 つの発言から、分かることを全部取り出す。
 *
 * 【設計】«1 月 9 日の 7 時に 4 人で、佐藤です» のように、客はまとめて言う。聞いた項目だけを見ると
 * 残りを聞き返すことになるので、毎回ぜんぶの項目を見る。直前に聞いた項目（asking）だけは、
 * 数字だけの返事も受け取る。
 */
import { hearDate, voiceClock, type DateWhy, type Heard } from "./hearDate";
import { hearTime, hearTimeShift, type TimeWhy } from "./hearTime";
import { hearParty, type PartyWhy, type PartyWords } from "./hearParty";
import { hearName, hearPhone, saysCallerNumber, type HeardName, type PhoneWhy } from "./hearContact";
import { hearAllergies, hearCourse, hearSeat, hearWish, type HeardAllergies } from "./hearWishes";
import { hearPurpose, hearQuestion, hearReply, type Purpose, type Reply, type ShopQuestion } from "./hearPurpose";
import { blank, foldName, readSpeech, type SpeechText } from "./text";
import type { Asking, TimeWords, VoiceStore } from "./types";

export type Hearing = {
	text: SpeechText;
	reply: Reply;
	purpose: Purpose | null;
	question: ShopQuestion | null;
	date: Heard<string, DateWhy>;
	time: Heard<TimeWords, TimeWhy>;
	timeShift: number | null;
	party: Heard<PartyWords, PartyWhy>;
	phone: Heard<string, PhoneWhy>;
	usesCallerNumber: boolean;
	name: HeardName | null;
	seat: Heard<string, "several">;
	course: Heard<string, "several" | "check">;
	allergies: HeardAllergies | null;
	wish: string | null;
};

export type HearContext = {
	store: VoiceStore;
	nowMs: number;
	asking: Asking["what"];
	/** 会話でもう出ている日 */
	near: string | null;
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
	// 番号の桁を «9 日» «4 人» と読まないよう、先に塗りつぶす
	const rest: SpeechText = phone.kind === "none" ? text : { raw: text.raw, plain: blank(text.plain, phone.spans) };
	const course = hearCourse(rest, store.courses, { isAsked: asking === "course" || asking === "courseCheck" });
	const facts = {
		text,
		reply: hearReply(rest),
		purpose: hearPurpose(rest),
		question: hearQuestion(rest, store.facts, foldName),
		date: hearDate(rest, clock, { isAsked: ASKS_DATE.includes(asking), near: ctx.near }),
		time: hearTime(rest, {
			isAsked: ASKS_TIME.includes(asking),
			nowMinute: clock.minute,
			slotMinutes: store.slotMinutes,
		}),
		timeShift: hearTimeShift(rest),
		party: hearParty(rest, {
			isAsked: asking === "party" || asking === "partyCheck",
			isChildrenAsked: asking === "children" || asking === "childCount",
		}),
		phone,
		usesCallerNumber: saysCallerNumber(rest),
		name: hearName(text, { isAsked: asking === "name" || asking === "nameCheck" }),
		seat: hearSeat(rest, store.seatTypes, { isAsked: asking === "seat" }),
		course,
		allergies: null,
		wish: hearWish(text),
	};
	const asked = asking === "allergies" ? hearAllergies(text, { isAsked: true }) : null;
	// アレルギーを聞いた返事が «あ、やっぱり 8 時で» なら、その言葉を品名として控えない
	const isOther = hasFacts(facts) || facts.purpose !== null || facts.question !== null;
	return { ...facts, allergies: asked && (asked.isSevere || !isOther) ? asked : hearAllergies(text) };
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
