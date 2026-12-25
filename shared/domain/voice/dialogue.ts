/**
 * #2194 規則の会話。鍵（音声モデル）が無くても、電話の受け答えを最後まで進める。
 *
 * 【設計】
 * - converse(状態, 出来事, 外の世界) → 次の状態と、話す文。時計・乱数・台帳は env から来るので、
 *   同じ順で同じことを渡せば必ず同じ会話になる（台本のテストがそのまま本番の動きになる）。
 * - 日時と人数を先に聞き、すぐ枠を押さえる。満席と分かる前に名前や電話を聞かない。
 * - 一度に聞くのは 1 つ。ただし客がまとめて言ったことは全部拾い、足りない分だけを聞く。
 * - 確定はここでは決めない。復唱への返事を desk.commitReadback に渡し、関所が通したものだけが予約になる。
 */
import type { RejectReason } from "../availability";
import { addDays } from "../serviceDate";
import {
	commitReadback,
	copySession,
	dropHold,
	EMPTY_DRAFT,
	endCall,
	ensureHold,
	findDuplicate,
	identifyBooking,
	latestReadback,
	identityQuestion,
	leaveMessage,
	leaveQuestion,
	markAsked,
	missingItems,
	openDaysNear,
	openPeriods,
	overlayChanges,
	phoneOf,
	prepareReadback,
	pushTurn,
	settleAiTurn,
	slotOf,
	summarize,
} from "./desk";
import { judgeAnswer } from "./gate";
import { hasFacts, hear, type HearContext, type Hearing } from "./hear";
import { hearBookingCode, hearName } from "./hearContact";
import { isInScopes, voiceClock } from "./hearDate";
import { PARTY_CHANGE } from "./hearParty";
import { CANNOT_COME, hearDuplicateAnswer } from "./hearPurpose";
import { minutesOf, resolveTime } from "./hearTime";
import { ANY, NO_COURSE } from "./hearWishes";
import { NO_EVIDENCE } from "./identity";
import { hoursWords, isFullReason, itemQuestion, JA, NOTES, type RestatedFacts } from "./say.ja";
import { readSpeech, type SpeechText } from "./text";
import type { Asking, DraftField, MessageKind, SlotOffer, SlotRefusal, Spoken, VoiceEnv, VoiceSession } from "./types";

export type VoiceEvent =
	| { type: "start" }
	| {
			type: "heard";
			text: string;
			/** 音声認識のほかの候補。受付時間や桁数に合うほうを選ぶ */
			alternatives?: readonly string[];
			/** AI が話し終える前に話し始めたか。省けない項目にして、渡し忘れを «はい» に数えない */
			cutIn: boolean;
	  }
	| { type: "silence" }
	| { type: "hangup" };

export type ConverseResult = { session: VoiceSession; lines: readonly Spoken[]; isEnded: boolean };

/** 1 通話の長さの上限。超えたら人へ回す */
const MAX_CALL_MS = 10 * 60_000;
const MAX_MISSES = 3;
/** 番号・日付・名前を 1 つずつ話しても足りる回数 */
const MAX_IDENTITY_ASKS = 5;
const MAX_SILENCES = 3;

/** 1 往復のあいだだけ使うもの */
type Flow = {
	s: VoiceSession;
	env: VoiceEnv;
	lines: Spoken[];
	h: Hearing;
	/** この発言で決まった項目。次の質問の前に言い直す */
	changed: Set<DraftField>;
	/** 質問に答えが返ってきた（聞き取れなかった、とは数えない） */
	touched: boolean;
};

export async function converse(session: VoiceSession, event: VoiceEvent, env: VoiceEnv): Promise<ConverseResult> {
	const s = copySession(session);
	const f: Flow = {
		s,
		env,
		lines: [],
		h: hear("", { store: env.store, nowMs: env.nowMs, asking: s.dialogue.asking.what, near: null }),
		changed: new Set(),
		touched: false,
	};
	if (s.isEnded) return { session: s, lines: [], isEnded: true };
	if (event.type === "start") ask(f, { what: "purpose" }, JA.greeting(env.store));
	else if (event.type === "heard") await onHeard(f, event);
	else if (event.type === "silence") await onSilence(f);
	else await onHangup(f);
	return { session: s, lines: f.lines, isEnded: s.isEnded };
}

function tell(f: Flow, words: Spoken): void {
	if (words.text === "") return;
	f.lines.push(words);
	pushTurn(f.s, { speaker: "ai", text: words.text, atMs: f.env.nowMs });
}

function ask(f: Flow, asking: Asking, words: Spoken): void {
	f.s.dialogue.asking = asking;
	tell(f, words);
}

// ---- 出来事 --------------------------------------------------------------------

/** AI の直前の発言が、最後まで届いたかを記録する */
function settleLastLine(f: Flow, isInterrupted: boolean): void {
	const last = f.s.turns[f.s.turns.length - 1];
	if (!last || last.speaker !== "ai") return;
	if (f.s.dialogue.asking.what === "readback") settleAiTurn(f.s, last.seq, isInterrupted, f.env);
	else if (isInterrupted) f.s.turns = f.s.turns.map((t) => (t.seq === last.seq ? { ...t, isInterrupted: true } : t));
}

async function onHeard(f: Flow, event: Extract<VoiceEvent, { type: "heard" }>): Promise<void> {
	const { s, env } = f;
	settleLastLine(f, event.cutIn);
	s.dialogue.silences = 0;
	const chosen = chooseHearing(f, [event.text, ...(event.alternatives ?? [])].slice(0, 5));
	f.h = chosen;
	pushTurn(s, { speaker: "caller", text: chosen.text.raw, atMs: env.nowMs });
	if (env.nowMs - s.startedMs > MAX_CALL_MS && !isFinishing(f)) return giveUp(f, "other", JA.tooLong);
	const heardAt = s.turns.length;
	await answer(f);
	if (isStuck(f)) {
		s.turns = s.turns.slice(0, heardAt);
		f.lines = [];
		if (s.dialogue.asking.what === "identity") return void (await handOffUnidentified(f));
		await giveUp(f, "callback", null, "同じ質問をくり返しても、ご希望を伺えませんでした。");
	}
}

/** 長い通話でも、あと一言で済むところは受ける。復唱への «はい»、折り返し先の番号、«ほかにはないです» */
function isFinishing({ s, h }: Flow): boolean {
	const { what } = s.dialogue.asking;
	if (what === "readback") return h.reply === "yes" && !hasFacts(h);
	if (what === "anythingElse") return (h.reply === "no" || h.purpose === "goodbye") && !hasFacts(h);
	return what === "messagePhone" || what === "messageBody";
}

/** 話が進まないので、店へ渡す。渡した後もまた進まなければ、同じやりとりを続けずに電話を終える */
async function giveUp(f: Flow, kind: MessageKind, line: Spoken | null, body?: string): Promise<void> {
	const { s, env } = f;
	if (s.dialogue.hasGivenUp) {
		tell(f, JA.goodbye);
		return endCall(s, env, null);
	}
	s.dialogue.hasGivenUp = true;
	return handOff(f, { kind, line, isUrgent: false, body });
}

/**
 * 同じ文を 3 回続けて返そうとしているか。数え方は質問ごとに違うので、どこかで数え忘れると
 * 客は電話が切れるまで同じ文を聞かされる。最後にここで必ず止める。
 */
function isStuck(f: Flow): boolean {
	const { s } = f;
	const { what } = s.dialogue.asking;
	if (s.isEnded || f.lines.length === 0) return false;
	// 伝言を聞いている間は、もう店へ渡す途中
	if (what === "messageBody" || what === "messagePhone") return false;
	const replies: string[] = [""];
	for (const turn of s.turns) {
		if (turn.speaker === "caller") replies.push("");
		else replies[replies.length - 1] += turn.text;
	}
	const [now, ...before] = replies.slice(-MAX_MISSES).reverse();
	return before.length === MAX_MISSES - 1 && before.every((reply) => reply === now);
}

async function answer(f: Flow): Promise<void> {
	const { s, h } = f;
	if (await handleAnytime(f)) return;
	const { asking } = s.dialogue;
	// «お名前をお願いします» に «やっぱりやめます»。聞き取れなかった名前として数えない
	if (asking.what !== "readback" && canGiveUp(f) && h.reply !== "yes") return void (await abandonDraft(f));
	if (await handleAnswer(f)) return;
	keepOpenCheck(f, asking);
	await handleRest(f);
}

/** «9 時半でよろしいですか» に別のことを答えられたら、受けた後でもう一度確かめる */
function keepOpenCheck(f: Flow, asking: Asking): void {
	const { h, s } = f;
	const isLeftOpen =
		((asking.what === "dateCheck" || asking.what === "dateChoice") && h.date.kind === "none") ||
		((asking.what === "timeCheck" || asking.what === "timeChoice") && h.time.kind === "none") ||
		(asking.what === "partyCheck" && h.party.kind === "none");
	if (isLeftOpen && !f.touched && h.reply !== "no" && hasFacts(h)) s.dialogue.pending = [asking, ...s.dialogue.pending];
}

async function onSilence(f: Flow): Promise<void> {
	const { s, env } = f;
	settleLastLine(f, false);
	s.dialogue.silences += 1;
	if (s.dialogue.silences >= MAX_SILENCES) {
		tell(f, JA.noVoiceEnd);
		await keepUnsentMessage(f);
		return endCall(f.s, f.env, null);
	}
	// 考えている間に枠が切れないよう、黙っている間も期限を見る
	if (s.hold && slotOf(s.draft)) await ensureHold(s, env);
	const { asking } = s.dialogue;
	tell(f, JA.noVoice);
	repeatQuestion(f);
}

/** 折り返し先や用件を聞いている途中で切れた伝言も、聞けたところまで残す */
async function keepUnsentMessage(f: Flow): Promise<void> {
	const { s, env } = f;
	const { asking } = s.dialogue;
	if (asking.what !== "messagePhone" && asking.what !== "messageBody") return;
	if (asking.what === "messageBody" && asking.kind === "sales") return;
	const body =
		asking.what === "messagePhone"
			? `${asking.body} / 折り返し先を伺う前に切れました`
			: withSummary(f, "ご用件を伺う前に切れました");
	await leaveMessage(s, env, { kind: asking.kind, isUrgent: asking.isUrgent, body });
	if (s.outcome === null || s.outcome === "info") s.outcome = "message";
	s.purpose = null;
}

async function onHangup(f: Flow): Promise<void> {
	settleLastLine(f, true);
	await keepUnsentMessage(f);
	await endCall(f.s, f.env, null);
}

// ---- 聞き取りの候補 --------------------------------------------------------------

/**
 * 音声認識が候補を複数返したとき、いま聞いている項目に合うものを選ぶ。
 * 合う候補が 2 つあって値が違えば、どちらとも決めずに聞き返す。
 */
function chooseHearing(f: Flow, texts: readonly string[]): Hearing {
	const { s, env } = f;
	const asking = s.dialogue.asking.what;
	// «2 月 8 日はいかがですか» と聞いた後の «じゃあ 12 日で» は、2 月 12 日
	const offered = "options" in s.dialogue.asking ? s.dialogue.asking.options[0] : null;
	const ctx: HearContext = {
		store: env.store,
		nowMs: env.nowMs,
		asking,
		near:
			s.draft.serviceDate ??
			s.target?.serviceDate ??
			((asking === "dateCheck" || asking === "dateChoice") && typeof offered === "string" ? offered : null),
		scopes: s.dialogue.dateScopes,
		allergies: s.draft.allergies,
		isAllergyOpen: s.draft.requests.includes(NOTES.allergyUnsure),
	};
	const all = texts.map((text) => hear(text, ctx));
	const [first] = all;
	if (all.length === 1 || asking === "readback") return first;
	const valueOf = (h: Hearing): string | null => {
		if (asking === "time" && h.time.kind === "value" && s.draft.serviceDate !== null) {
			const resolved = resolveTime(h.time.value, openPeriods(env.store, s.draft.serviceDate), env.store.slotMinutes);
			return resolved.kind === "value" ? String(resolved.minute) : null;
		}
		if (asking === "date" && h.date.kind === "value") return h.date.value;
		if (asking === "party" && h.party.kind === "value" && h.party.value.kind === "total") {
			return h.party.value.partySize <= env.store.maxParty ? String(h.party.value.partySize) : null;
		}
		if (asking === "phone" && h.phone.kind === "value") return h.phone.value;
		return null;
	};
	const fitting = all.filter((h) => valueOf(h) !== null);
	const values = [...new Set(fitting.map(valueOf))];
	if (values.length === 0) return first;
	if (values.length > 1 && valueOf(first) !== null) {
		const [a, b] = fitting.filter((h, i) => fitting.findIndex((other) => valueOf(other) === valueOf(h)) === i);
		if (asking === "time" && a.time.kind === "value" && b.time.kind === "value") {
			return { ...a, time: { kind: "ambiguous", options: [a.time.value, b.time.value], why: "several", spans: [] } };
		}
		if (asking === "date" && a.date.kind === "value" && b.date.kind === "value") {
			return { ...a, date: { kind: "ambiguous", options: [a.date.value, b.date.value], why: "several", spans: [] } };
		}
		if (asking === "party") return { ...a, party: { kind: "none" } };
		return a;
	}
	return fitting[0];
}

// ---- どの状態でも効くこと ----------------------------------------------------------

/** «ちょっと待ってください、確認します»。考えている人に «もう一度お願いします» と言わない */
const WAIT =
	/待って|待ち(?:くだ|いただ)|お待ち|確認し(?:ます|てみ|てから|てき)|聞いて(?:み|き)ます|調べ(?:ます|てみ)|見てみます/;
/** «お待たせしました»。戻ってきた合図なので、同じことをもう一度聞く */
const BACK = /お待たせ|おまたせ/;

function handleWaiting(f: Flow): boolean {
	const { s, h } = f;
	const { asking } = s.dialogue;
	const { plain } = h.text;
	// «確認します» はアレルギーが分からないという返事でもあるが、電話口で確かめているなら待つ
	const { allergies } = h;
	const isLooking = allergies?.isUnsure === true && allergies.items.length === 0 && WAIT.test(plain);
	const isOther = hasFacts(isLooking ? { ...h, allergies: null } : h) || h.purpose !== null || h.question !== null;
	if (isOther || /後で|あとで|後日/.test(plain) || h.reply === "yes" || h.reply === "no") return false;
	if (BACK.test(plain)) {
		// 復唱の途中で待ってもらっていたら、もう一度読んでから返事をもらう（changeWhat が受ける）
		if (asking.what === "changeWhat" || asking.what === "readback") return false;
		repeatQuestion(f);
		return true;
	}
	if (!WAIT.test(plain)) return false;
	if (asking.what === "readback") s.dialogue.asking = { what: "changeWhat" };
	tell(f, JA.takeYourTime);
	return true;
}

async function handleAnytime(f: Flow): Promise<boolean> {
	const { s, h, env } = f;
	const { asking } = s.dialogue;
	// 伝言の中身に «店長に» や «遅れる» が入っていても、伝言として受ける
	if (asking.what === "messageBody" || asking.what === "messagePhone") return false;
	if (handleWaiting(f)) return true;
	switch (h.purpose) {
		case "tampering":
			tell(f, JA.onlyBookings);
			if (asking.what !== "purpose") repeatQuestion(f);
			return true;
		case "are_you_ai":
			tell(f, JA.iAmAi);
			repeatQuestion(f);
			return true;
		case "human":
			await handOff(f, { kind: "callback", line: null, isUrgent: false, needsBody: true });
			return true;
		case "sales":
			// 予約の話が始まっている人を、営業電話として扱わない
			if (s.purpose !== null || hasFacts(h)) break;
			ask(f, { what: "messageBody", kind: "sales", isUrgent: false }, JA.askSales);
			return true;
		case "recording":
			if (!isUntouched(f)) break;
			tell(f, JA.recordingEnd);
			await endCall(s, env, "sales");
			return true;
		case "wrong_number":
			// 番号を聞いているときの «番号を間違えました» は、番号の言い直し
			if (!isUntouched(f) || asking.what !== "purpose") break;
			tell(f, JA.wrongNumber);
			await endCall(s, env, "info");
			return true;
		case "which_shop":
			if (!isUntouched(f)) break;
			ask(f, { what: "purpose" }, JA.thisShop(env.store));
			return true;
		case "complaint":
			if (!isUntouched(f)) break;
			await handOff(f, {
				kind: "callback",
				line: JA.complaint,
				isUrgent: true,
				body: `ご意見のお電話です: ${h.text.raw}`,
			});
			return true;
		case "abuse":
			if (!s.dialogue.hasWarned) {
				s.dialogue.hasWarned = true;
				tell(f, JA.abuseWarning);
				repeatQuestion(f);
				return true;
			}
			tell(f, JA.abuseEnd);
			await leaveMessage(s, env, {
				kind: "other",
				isUrgent: false,
				body: withSummary(f, "暴言が続いたため、AI が通話を終えました。"),
			});
			await endCall(s, env, s.written.length > 0 ? null : "message");
			return true;
		case "english":
			tell(f, JA.english);
			await handOff(f, { kind: "callback", line: null, isUrgent: false, body: "英語でのお電話です。" });
			return true;
		case "late": {
			const minutes = /(\d{1,3})分/.exec(h.text.plain);
			if (!minutes && asking.what !== "lateMinutes") {
				ask(f, { what: "lateMinutes" }, JA.askLateMinutes);
				return true;
			}
			await takeLateNote(f, minutes ? Number(minutes[1]) : null);
			return true;
		}
		case "lost_item":
			await handOff(f, { kind: "lost_item", line: null, isUrgent: false, body: h.text.raw, skipsTransfer: true });
			return true;
		case "message":
			ask(f, { what: "messageBody", kind: "other", isUrgent: false }, JA.askMessage);
			return true;
	}
	if (h.allergies?.isSevere) {
		s.draft.allergies = [...new Set([...s.draft.allergies, ...h.allergies.items])];
		// 命にかかわる話は、言われた言葉のまま店へ渡す
		await handOff(f, {
			kind: "allergy",
			line: JA.severeAllergy,
			isUrgent: true,
			body: `アレルギーのお話: ${h.text.raw}`,
		});
		return true;
	}
	return false;
}

/** まだ何の用件も始まっていない。予約の途中の人を、営業や苦情の電話として扱わない */
const isUntouched = ({ s }: Flow): boolean => s.purpose === null && s.written.length === 0;

/** «予約が取れているか確認したい» */
const isChecking = (plain: string): boolean =>
	/確認|確かめ|(?:取れて|とれて|入って|できて)(?:い)?(?:る|ます)/.test(plain);

/** 予約の中身は電話で読み上げない（発信者の番号は偽装できる）。店の人から伝える */
const handOffCheck = (f: Flow): Promise<void> =>
	handOff(f, { kind: "callback", line: null, isUrgent: false, body: "ご予約の内容の確認のご希望です。" });

async function takeLateNote(f: Flow, minutes: number | null): Promise<void> {
	const { env } = f;
	const body = minutes === null ? "遅れるとのご連絡です。" : `${minutes}分ほど遅れるとのご連絡です。`;
	if (env.canTransfer) return handOff(f, { kind: "late", line: null, isUrgent: true, body });
	const isLeft = await leaveMessage(f.s, env, { kind: "late", body, isUrgent: true });
	f.s.outcome ??= "message";
	ask(f, { what: "anythingElse" }, isLeft ? JA.lateNoted(minutes) : JA.messageFailed);
}

// ---- 人へ回す ------------------------------------------------------------------

type HandOff = {
	kind: MessageKind;
	line: Spoken | null;
	isUrgent: boolean;
	body?: string;
	/** 用件がまだ分からない。つながらなければ聞く */
	needsBody?: boolean;
	/** 店の電話を鳴らさず、伝言だけにする */
	skipsTransfer?: boolean;
};

async function handOff(f: Flow, to: HandOff): Promise<void> {
	const { s, env } = f;
	if (to.line) tell(f, to.line);
	const body = [to.body, summarize(s, env.store)].filter(Boolean).join(" / ");
	let isNoted = false;
	if (env.canTransfer && !to.skipsTransfer) {
		// つながった人が聞き直さなくて済むよう、鳴らす前に要点を書いておく
		isNoted = await leaveMessage(s, env, {
			kind: to.kind,
			body: body || "店の者をご希望です。",
			isUrgent: to.isUrgent,
		});
		tell(f, JA.transferring);
		const answer = await env.ledger.transfer({ callId: s.callId, reason: to.kind }).catch(() => null);
		if (answer?.status === "connected") return endCall(f.s, f.env, "transferred");
		tell(f, JA.noAnswer);
	}
	if (to.needsBody && body === "") {
		return ask(f, { what: "messageBody", kind: to.kind, isUrgent: to.isUrgent }, JA.askMessage);
	}
	await takeMessage(f, { kind: to.kind, isUrgent: to.isUrgent, body: body || "店の者をご希望です。" }, isNoted);
}

async function takeMessage(
	f: Flow,
	m: { kind: MessageKind; isUrgent: boolean; body: string },
	isAlreadyLeft = false,
): Promise<void> {
	const { s, env } = f;
	if (phoneOf(s) === null && m.kind !== "sales") {
		return ask(f, { what: "messagePhone", ...m }, JA.askMessagePhone);
	}
	const isLeft = isAlreadyLeft || (await leaveMessage(s, env, m));
	if (m.kind === "sales") {
		tell(f, isLeft ? JA.salesTaken : JA.messageFailed);
		return endCall(f.s, f.env, "sales");
	}
	await dropHold(s, env);
	if (s.written.length === 0) s.outcome = "message";
	s.purpose = null;
	ask(f, { what: "anythingElse" }, isLeft ? JA.messageTaken : JA.messageFailed);
}

// ---- 聞いたことへの返事 ------------------------------------------------------------

const ORDINALS = [/最初の|1つ目|1番目|初めの|始めの/, /2つ目|2番目/, /3つ目|3番目/];
const EARLIER = /早い|はやい|先の|前の|近い|手前/;
const LATER = /遅い|おそい|後の|後ろ|あとの/;

/** «2 つ目で» は挙げた順、«早いほうで» は日時の順で選ぶ */
function pickByWords<T>(
	plain: string,
	options: readonly T[],
	orderOf: (option: T) => string | number,
	/** «早いほう» を選ぶ範囲。省くと全部 */
	poolOf?: (options: readonly T[]) => readonly T[],
): T | null {
	if (options.length < 2) return null;
	const at = ORDINALS.findIndex((ordinal) => ordinal.test(plain));
	if (at >= 0) return options[at] ?? null;
	if (/最後の/.test(plain)) return options[options.length - 1];
	const [isEarlier, isLater] = [EARLIER.test(plain), LATER.test(plain)];
	if (isEarlier === isLater) return null;
	const pool = poolOf ? poolOf(options) : options;
	const sorted = [...pool].sort((a, b) => (orderOf(a) < orderOf(b) ? -1 : 1));
	return isEarlier ? sorted[0] : sorted[sorted.length - 1];
}

/** 取るのをやめる言い方。«そのままで» は、変更の途中でだけ «変えない» の意味になる */
function givesUp(f: Flow): boolean {
	const { plain } = f.h.text;
	if (
		/元のまま|(?:もう|じゃあ|それなら|なら|では)、?(?:いい|結構|けっこう)です|やめ(?:ます|ておき|とき|ておく|にし)|また(?:今度|後で|あとで|掛け|かけ|電話|連絡|改め)|改めて(?:掛け|かけ|電話|連絡)|(?:考え|検討し)(?:ます|てから|てみ)/.test(
			plain,
		)
	)
		return true;
	return f.s.purpose === "change" && /そのまま(?:で|に)|変え(?:なくて|ないで)/.test(plain);
}

/** 用件の途中で、ほかに何も言わずにやめると言ったか */
function canGiveUp(f: Flow): boolean {
	const { asking } = f.s.dialogue;
	const isBetween = isBetweenPurposes(asking) || asking.what === "messageBody" || asking.what === "messagePhone";
	return f.s.purpose !== null && !isBetween && givesUp(f) && !hasFacts(f.h);
}

/** 1 つの用件が終わり、次の用件を聞いているところか */
const isBetweenPurposes = ({ what }: Asking): boolean =>
	what === "purpose" || what === "anythingElse" || what === "bookAfterAnswer" || what === "existing";

/** 直前の質問への返事を受け取る。会話を進め終えたら true */
async function handleAnswer(f: Flow): Promise<boolean> {
	const { s, h, env } = f;
	const { draft: d, dialogue } = s;
	const { asking } = dialogue;
	const plain = h.text.plain;
	// «キャンセル待ちになさいますか»«7 時半でしたらご用意できます» への «結構です» は断り。
	// 復唱への «はい、結構です» とは違う
	const isOffered = asking.what === "bookAfterAnswer" || asking.what === "waitlist" || asking.what === "slot";
	const isDeclined = isOffered && /^(?:いえ|いや|はい|じゃあ|では|なら|もう|、)*(?:結構|けっこう)/.test(plain);
	const isYes = h.reply === "yes" && !isDeclined;
	const isNo = h.reply === "no" || isDeclined;
	const touch = () => {
		f.touched = true;
	};

	switch (asking.what) {
		case "dateCheck":
		case "dateChoice": {
			const { options } = asking;
			const setDate = (date: string) => {
				// «1 月 9 日でよろしいですか» に «はい» なら、もう言い直さない
				setServiceDate(f, date, asking.what === "dateChoice" || date !== options[0]);
				h.date = { kind: "none" };
				touch();
			};
			if (h.date.kind === "ambiguous") {
				const heard = h.date;
				const agreed = options.filter((date) =>
					heard.why === "too_wide" ? isInScopes(date, heard.scopes ?? []) : heard.options.includes(date),
				);
				// «いえ、その次の週です» は 1 日に決まっても、日付そのものは言われていない。挙げて確かめる
				if (agreed.length === 1 && heard.why === "too_wide" && agreed[0] !== options[0])
					h.date = { kind: "ambiguous", options: agreed, why: "around", spans: heard.spans };
				else if (agreed.length === 1) setDate(agreed[0]);
				return false;
			}
			if (h.date.kind !== "none") return false;
			const picked = pickByWords(plain, options, (date) => date);
			if (picked) setDate(picked);
			else if (isYes && (asking.what === "dateCheck" || options.length === 1)) setDate(options[0]);
			else if (isYes) {
				dialogue.misses += 1;
				ask(f, asking, JA.chooseDate(options, false));
				return true;
			} else if (isNo) {
				touch();
				const rest = asking.what === "dateCheck" ? options.slice(1) : [];
				if (!hasFacts(h)) {
					if (rest.length > 0) ask(f, { what: "dateCheck", options: rest }, JA.checkDate(rest[0]));
					else ask(f, { what: "date" }, JA.askDate);
					return true;
				}
			}
			return false;
		}
		case "timeCheck":
		case "timeChoice": {
			const { options } = asking;
			const setTime = (minute: number) => {
				d.minute = minute;
				d.timeWords = null;
				if (asking.what === "timeChoice") f.changed.add("time");
				h.time = { kind: "none" };
				touch();
			};
			if (h.time.kind === "value") {
				const minutes = minutesOf(h.time.value);
				const agreed = options.filter((minute) => minutes.includes(minute));
				if (agreed.length === 1) setTime(agreed[0]);
				return false;
			}
			if (h.time.kind !== "none") return false;
			// «お昼で»«夜のほう»
			const byPart = options.filter((minute) =>
				/昼|ひる/.test(plain) ? minute < 16 * 60 : /夜|よる|夕/.test(plain) ? minute >= 16 * 60 : false,
			);
			const picked = byPart.length === 1 ? byPart[0] : pickByWords(plain, options, (minute) => minute);
			if (picked !== null) setTime(picked);
			else if (isYes && options.length === 1) setTime(options[0]);
			else if (isYes) {
				dialogue.misses += 1;
				ask(f, asking, JA.chooseTime(options));
				return true;
			} else if (isNo && !hasFacts(h)) {
				touch();
				d.timeWords = null;
				ask(f, { what: "time" }, JA.askTime);
				return true;
			}
			return false;
		}
		case "partyCheck": {
			const [first, ...rest] = asking.options;
			if (h.party.kind !== "none") return false;
			if (isYes) {
				d.partySize = first.partySize;
				d.childCount = first.childCount;
				f.changed.add("party");
				touch();
			} else if (isNo && !hasFacts(h)) {
				touch();
				if (rest.length > 0) {
					ask(f, { what: "partyCheck", options: rest }, JA.checkParty(rest[0].partySize, rest[0].childCount));
				} else ask(f, { what: "party" }, JA.askParty);
				return true;
			}
			return false;
		}
		case "children":
		case "childCount": {
			if (h.party.kind === "value" && h.party.value.kind === "total" && h.party.value.childCount === null && !isNo) {
				const { partySize } = h.party.value;
				// «1 人います»。全部の人数より少なければ、子どもの数のこと
				if (d.partySize !== null && partySize < d.partySize) {
					h.party = { ...h.party, value: { kind: "children", childCount: partySize } };
				}
			}
			if (h.party.kind !== "none") return false;
			// «はい、います»«子どもがいます»
			const hasChildren = isYes || /(?:い|居|お)り?ます|連れて/.test(plain);
			if (isNo || /大人だけ|おとなだけ|全員大人|大丈夫/.test(plain)) {
				d.childCount = 0;
				touch();
			} else if (hasChildren && asking.what === "children") {
				ask(f, { what: "childCount" }, JA.askChildCount);
				return true;
			}
			return false;
		}
		case "seat":
			if (h.seat.kind === "none" && h.wish !== null) {
				markAsked(d, "seat");
				touch();
			}
			return false;
		case "course":
			return false;
		case "courseCheck": {
			if (h.course.kind !== "none") return false;
			if (isYes && asking.options.length === 1) {
				d.courseId = asking.options[0];
				markAsked(d, "course");
				touch();
			} else if (isNo && !hasFacts(h)) {
				touch();
				ask(f, { what: "course" }, JA.askCourse(env.store, env.store.ask.course === "required"));
				return true;
			}
			return false;
		}
		case "name": {
			if (h.name) {
				// ほかのことも一緒に言われたら、受け終えてから進む。名前は復唱でもう一度言う
				if (!h.name.isKnown && !hasFacts({ ...h, name: null })) {
					ask(f, { what: "nameCheck", name: h.name.name }, JA.checkName(h.name.name));
					return true;
				}
				setName(f, h.name.name);
				touch();
				return false;
			}
			if (hasFacts(h) || h.purpose !== null || h.question !== null) return false;
			return missName(f);
		}
		case "nameCheck": {
			if (h.name && !isYes) {
				// 言い直した名前は、もう確かめ直さない（復唱でもう一度言う）
				setName(f, h.name.name);
				touch();
				return false;
			}
			// «はい、あと窓側がいいです» の «はい» は、名前への返事
			if (isYes || (hasFacts(h) && /^(?:はい|ええ|うん)/.test(plain))) {
				d.guestName = asking.name;
				markAsked(d, "name");
				touch();
				return false;
			}
			if (hasFacts(h) || h.purpose !== null || h.question !== null) return false;
			return missName(f);
		}
		case "callerPhone": {
			if (h.phone.kind === "value") {
				if (h.phone.value === s.callerPhoneE164) return (acceptPhone(f, h.phone.value), false);
				ask(f, { what: "phoneCheck", phoneE164: h.phone.value }, JA.checkPhone(h.phone.value));
				return true;
			}
			if (isYes || (h.usesCallerNumber && !isNo)) return (acceptPhone(f, s.callerPhoneE164!), false);
			const isOther = /別の|ほかの|他の|番号|携帯|妻|夫|家の|会社の/.test(plain);
			// «いや、渡部です» は、直前に言い返した名前の言い直し
			if (h.name && !isOther) return false;
			if (isNo || isOther) {
				touch();
				ask(f, { what: "phone" }, h.phone.kind === "invalid" ? phoneProblem(h) : JA.askPhone);
				return true;
			}
			return false;
		}
		case "phone":
		case "phoneCheck": {
			if (h.phone.kind === "value") {
				if (asking.what === "phoneCheck" && h.phone.value === asking.phoneE164)
					return (acceptPhone(f, h.phone.value), false);
				ask(f, { what: "phoneCheck", phoneE164: h.phone.value }, JA.checkPhone(h.phone.value));
				return true;
			}
			if (asking.what === "phoneCheck" && isYes) return (acceptPhone(f, asking.phoneE164), false);
			if (asking.what === "phone" && h.usesCallerNumber && s.callerPhoneE164)
				return (acceptPhone(f, s.callerPhoneE164), false);
			if (h.phone.kind === "invalid" || (asking.what === "phoneCheck" && isNo && !hasFacts(h))) {
				dialogue.misses += 1;
				if (dialogue.misses >= MAX_MISSES) {
					await giveUp(f, "callback", null, "お電話番号を聞き取れませんでした。");
					return true;
				}
				ask(f, { what: "phone" }, h.phone.kind === "invalid" ? phoneProblem(h) : JA.askPhone);
				return true;
			}
			return false;
		}
		case "allergies": {
			if (h.allergies) {
				markAsked(d, "allergies");
				touch();
				return false;
			}
			// «はい、あります»
			if (isYes || /^(?:はい|ええ|うん|、)*(?:あり|ある|い(?:ます|る))/.test(plain)) {
				ask(f, asking, JA.askAllergyItems);
				return true;
			}
			return false;
		}
		case "slot":
			if (isDeclined) h.reply = "no";
			return answerOffers(f, asking.options);
		case "waitlist": {
			if (h.purpose === "waitlist" || (isYes && !hasFacts(h))) {
				s.purpose = "waitlist";
				await advance(f);
				return true;
			}
			if (hasFacts(h)) return false;
			if (isNo || h.purpose === "goodbye") {
				if (s.purpose === "change") tell(f, JA.keptAsIs);
				await dropHold(s, env);
				s.purpose = null;
				s.outcome ??= "info";
				ask(f, { what: "anythingElse" }, JA.anythingElse);
				return true;
			}
			return false;
		}
		case "duplicate": {
			const answer = hearDuplicateAnswer(h.text);
			if (answer === "change") {
				await dropHold(s, env);
				const said = d;
				s.draft = { ...said, asked: [] };
				s.duplicate = "none";
				s.purpose = "change";
				// 同じ番号から掛けていて、日付も客が先に言っている
				s.evidence = { ...NO_EVIDENCE, serviceDate: said.serviceDate };
				await advance(f);
				return true;
			}
			if (answer === "separate") {
				s.duplicate = "separate";
				touch();
				return false;
			}
			dialogue.misses += 1;
			if (dialogue.misses >= 2) {
				await handOff(f, {
					kind: "duplicate",
					line: null,
					isUrgent: false,
					body: "同じ日に別のご予約があり、追加か変更か確かめられませんでした。",
				});
				return true;
			}
			ask(f, asking, JA.askDuplicate);
			return true;
		}
		case "readback":
			return answerReadback(f);
		case "bookAfterAnswer": {
			if (isYes || h.purpose === "create") {
				s.purpose = "create";
				touch();
			} else if ((isNo || h.purpose === "goodbye") && !hasFacts(h)) {
				ask(f, { what: "anythingElse" }, JA.anythingElse);
				return true;
			}
			return false;
		}
		case "existing": {
			if (h.purpose === "change" || h.purpose === "cancel") {
				await startFinding(f, h.purpose, true);
				return true;
			}
			if (h.purpose === "create" || h.purpose === "availability" || h.purpose === "waitlist") return false;
			if (h.question !== null) return false;
			if (isChecking(plain)) {
				await handOffCheck(f);
				return true;
			}
			if (hasFacts(h) || (isYes && !env.store.allowCancel)) {
				// «8 時にしたいんです»。言い方が «変更» でなくても、中身を言えば変更
				await startFinding(f, "change", true);
				return true;
			}
			if (isNo || h.purpose === "goodbye") {
				ask(f, { what: "anythingElse" }, JA.anythingElse);
				return true;
			}
			return false;
		}
		case "identity": {
			collectEvidence(f, h, h.text);
			await advance(f);
			return true;
		}
		case "changeWhat": {
			if (hasFacts(h) || h.purpose !== null || h.question !== null) return false;
			// «あ、やっぱりそれで合ってます»«お待たせしました、大丈夫です»。もう一度読んでから «はい» をもらう
			if ((isYes || BACK.test(plain) || /大丈夫|合って|間違いない/.test(plain)) && latestReadback(s)) {
				await advance(f);
				return true;
			}
			return false;
		}
		case "messageBody":
			if (h.phone.kind === "value") d.guestPhoneE164 = h.phone.value;
			await takeMessage(f, { kind: asking.kind, isUrgent: asking.isUrgent, body: withSummary(f, h.text.raw) });
			return true;
		case "messagePhone": {
			if (h.phone.kind === "value") d.guestPhoneE164 = h.phone.value;
			else {
				dialogue.misses += 1;
				if (dialogue.misses < 2) {
					ask(f, asking, h.phone.kind === "invalid" ? phoneProblem(h) : JA.askMessagePhone);
					return true;
				}
				// 番号が取れなくても、伝言は捨てない
				const isLeft = await leaveMessage(s, env, {
					kind: asking.kind,
					isUrgent: asking.isUrgent,
					body: `${asking.body} / 折り返し先は聞き取れませんでした`,
				});
				await dropHold(s, env);
				s.purpose = null;
				if (s.written.length === 0) s.outcome = "message";
				ask(f, { what: "anythingElse" }, isLeft ? JA.messageTakenWithoutPhone : JA.messageFailed);
				return true;
			}
			await takeMessage(f, asking);
			return true;
		}
		case "lateMinutes": {
			const minutes = /(\d{1,3})(?:分|$)/.exec(plain);
			await takeLateNote(f, minutes ? Number(minutes[1]) : null);
			return true;
		}
		case "anythingElse": {
			if (h.purpose !== null && h.purpose !== "goodbye") return false;
			if (hasFacts(h) || h.question) return false;
			if (/^(?:はい|ええ|うん)[、。]?$/.test(plain)) {
				ask(f, { what: "purpose" }, JA.askPurpose);
				return true;
			}
			tell(f, JA.goodbye);
			await endCall(f.s, f.env, null);
			return true;
		}
		default:
			return false;
	}
}

function setName(f: Flow, name: string): void {
	f.s.draft.guestName = name;
	markAsked(f.s.draft, "name");
	f.changed.add("name");
}

function acceptPhone(f: Flow, phoneE164: string): void {
	const { draft } = f.s;
	draft.guestPhoneE164 = phoneE164;
	draft.isPhoneChecked = true;
	f.h.phone = { kind: "none" };
	f.touched = true;
}

/** 名前を 2 回聞き取れなければ、番号で探せるので先へ進む */
async function missName(f: Flow): Promise<true> {
	const { dialogue, draft } = f.s;
	dialogue.nameMisses += 1;
	if (dialogue.nameMisses < 2) {
		ask(f, { what: "name" }, dialogue.asking.what === "nameCheck" ? JA.askName : JA.again);
		return true;
	}
	markAsked(draft, "name");
	tell(f, JA.nameSkipped);
	await advance(f);
	return true;
}

function phoneProblem(h: Hearing): Spoken {
	if (h.phone.kind !== "invalid") return JA.askPhone;
	return h.phone.why === "too_short"
		? JA.phoneTooShort
		: h.phone.why === "too_long"
			? JA.phoneTooLong
			: JA.phoneBadPrefix;
}

const withSummary = (f: Flow, text: string) => [text, summarize(f.s, f.env.store)].filter(Boolean).join(" / ");

async function answerOffers(f: Flow, options: readonly SlotOffer[]): Promise<boolean> {
	const { s, h } = f;
	const { draft: d } = s;
	const plain = h.text.plain;
	let left = [...options];
	if (h.date.kind === "value") {
		const { value } = h.date;
		left = left.filter((offer) => offer.serviceDate === value);
	}
	if (h.time.kind === "value") {
		const minutes = minutesOf(h.time.value);
		left = left.filter((offer) => minutes.includes(offer.minute));
	}
	if (h.seat.kind === "value" && h.seat.value !== ANY) {
		const { value } = h.seat;
		left = left.filter((offer) => offer.seatTypeId === value);
	}
	const hasChoice =
		h.date.kind === "value" || h.time.kind === "value" || (h.seat.kind === "value" && h.seat.value !== ANY);
	const picked = hasChoice
		? left.length === 1
			? left[0]
			: null
		: pickByWords(
				plain,
				options,
				(o) => `${o.serviceDate}:${1000 + o.minute}`,
				// «早いほうで» は同じ日の中の早い時刻。前の日のことではない
				(all) => {
					const sameDay = all.filter((o) => o.serviceDate === all[0].serviceDate);
					return sameDay.length > 1 ? sameDay : all;
				},
			);
	const take = picked ?? (h.reply === "yes" && options.length === 1 && !hasFacts(h) ? options[0] : null);
	if (take) {
		d.serviceDate = take.serviceDate;
		d.minute = take.minute;
		d.timeWords = null;
		if (take.seatTypeId !== null) d.seatTypeId = take.seatTypeId;
		f.changed.add("date").add("time");
		if (take.seatTypeId !== null) f.changed.add("seat");
		h.date = { kind: "none" };
		h.time = { kind: "none" };
		h.seat = { kind: "none" };
		f.touched = true;
		return false;
	}
	if (hasFacts(h)) return false;
	if (h.reply === "yes") {
		s.dialogue.misses += 1;
		const [first] = options;
		const isSameDay = options.every((o) => o.serviceDate === first.serviceDate);
		ask(
			f,
			s.dialogue.asking,
			isSameDay
				? JA.chooseTime([...new Set(options.map((o) => o.minute))])
				: JA.chooseDate([...new Set(options.map((o) => o.serviceDate))], false),
		);
		return true;
	}
	if (h.reply === "no" || /無理|合わない|難し|ほかの日|他の日|別の日|どれも/.test(plain)) {
		ask(f, { what: "waitlist" }, JA.askOtherOrWaitlist);
		return true;
	}
	return false;
}

/** 復唱への返事。«はい» だけが確定へ進む */
async function answerReadback(f: Flow): Promise<boolean> {
	const { s, h, env } = f;
	const { dialogue } = s;
	const readback = latestReadback(s)!;
	if (readback.status === "interrupted") {
		// 途中の «はいはい» は数えない。直したいことを言ったのなら、それを受ける
		if (hasFacts(h) || h.reply === "no" || h.purpose === "cancel") {
			if (h.purpose === "cancel" && readback.kind !== "cancel") return abandonDraft(f);
			if (hasFacts(h)) return false;
			ask(f, { what: "changeWhat" }, JA.whatIsWrong);
			return true;
		}
		dialogue.cutReadbacks += 1;
		if (dialogue.cutReadbacks >= MAX_MISSES) {
			await giveUp(f, "callback", null, "復唱を最後まで聞いていただけませんでした。");
			return true;
		}
		tell(f, JA.readbackAgain);
		await startReadback(f);
		return true;
	}
	const answer = judgeAnswer(h.text.raw, { snapshot: readback.snapshot, store: env.store, nowMs: env.nowMs });
	if (answer === "yes") {
		await commit(f, readback.id);
		return true;
	}
	if (readback.kind !== "cancel" && (h.purpose === "cancel" || (givesUp(f) && !hasFacts(h)))) return abandonDraft(f);
	if (h.question !== null) return false;
	if ((answer === "unclear" || answer === "unknown") && !hasFacts(h)) {
		const misses = dialogue.misses + 1;
		dialogue.misses = misses;
		if (misses >= MAX_MISSES) {
			await giveUp(f, "callback", null, "ご予約の内容に、はっきりしたお返事をいただけませんでした。");
			return true;
		}
		if (answer === "unknown") {
			tell(f, JA.readbackOnceMore);
			await startReadback(f);
			dialogue.misses = misses;
		} else tell(f, JA.yesOrNo);
		return true;
	}
	if (readback.kind === "cancel") {
		if (h.purpose === "change" && env.store.allowChange && s.target) {
			// 本人とはもう確かめてある
			s.purpose = "change";
			s.draft = overlayChanges(EMPTY_DRAFT, s.target);
			f.touched = true;
			return false;
		}
		s.target = null;
		if (hasFacts(h)) {
			// «9 日じゃなくて 15 日のほうです»。取り消す相手を探し直す
			s.evidence = NO_EVIDENCE;
			collectEvidence(f, h, h.text);
			await advance(f);
			return true;
		}
		tell(f, JA.keptAsIs);
		s.purpose = null;
		s.outcome ??= "info";
		ask(f, { what: "anythingElse" }, JA.anythingElse);
		return true;
	}
	if (hasFacts(h)) return false;
	ask(f, { what: "changeWhat" }, JA.whatIsWrong);
	return true;
}

/** 予約を取っている途中の «やっぱりやめます» */
async function abandonDraft(f: Flow): Promise<true> {
	const { s, env } = f;
	await dropHold(s, env);
	tell(f, s.purpose === "change" || s.purpose === "cancel" ? JA.keptAsIs : JA.abandonedDraft);
	s.purpose = null;
	s.draft = { ...EMPTY_DRAFT };
	s.dialogue.dateScopes = [];
	s.target = null;
	s.duplicate = "none";
	s.outcome ??= "info";
	ask(f, { what: "anythingElse" }, JA.anythingElse);
	return true;
}

// ---- 用件と中身 ------------------------------------------------------------------

async function handleRest(f: Flow): Promise<void> {
	const { s, h } = f;
	const { asking } = s.dialogue;
	const isFresh = isBetweenPurposes(asking);
	const isExisting = h.purpose === "existing" && isFresh;

	if (canGiveUp(f)) return void (await abandonDraft(f));
	if (h.question && (!f.touched || h.question.kind === "fact")) {
		await answerQuestion(f);
		// 質問だけなら、答えて元の質問へ戻る。«個室はありますか» の «個室» は、選んだとは限らない
		const isOnlyQuestion =
			!f.touched &&
			!isExisting &&
			h.date.kind === "none" &&
			h.time.kind === "none" &&
			h.party.kind === "none" &&
			h.phone.kind === "none" &&
			h.name === null &&
			h.allergies === null;
		if (isOnlyQuestion) {
			// 答えの中の時刻に «はい» と言ったのかもしれないので、復唱は初めからやり直す
			if (asking.what === "readback") return startReadback(f);
			if ((s.purpose !== null && !isFresh) || asking.what === "existing") repeatQuestion(f);
			else ask(f, { what: "bookAfterAnswer" }, JA.bookToo);
			s.outcome ??= s.purpose === null ? "info" : null;
			return;
		}
	}

	if (h.purpose === "cancel" && !(s.purpose === "cancel" && !isFresh)) {
		// いま取っている途中なら «やめる»。取った後や、初めの用件なら «予約の取消»
		if (!isFresh && s.purpose !== null) return void (await abandonDraft(f));
		return startFinding(f, "cancel");
	}
	if (h.purpose === "change" && isFresh) return startFinding(f, "change");
	if (isExisting) {
		s.evidence = NO_EVIDENCE;
		collectEvidence(f, h, h.text);
		if (isChecking(h.text.plain)) return handOffCheck(f);
		return ask(f, { what: "existing" }, JA.askChangeOrCancel);
	}
	if (isFresh && s.written.length > 0 && hasFacts(h) && h.purpose !== "create" && s.target)
		return startFinding(f, "change");
	if (h.purpose === "waitlist" && s.purpose !== "waitlist") {
		if (isFresh) resetDraft(f);
		s.purpose = "waitlist";
		f.touched = true;
	} else if (
		isFresh &&
		(h.purpose === "create" || h.purpose === "availability" || hasFacts(h) || s.purpose === "create")
	) {
		if (asking.what !== "bookAfterAnswer") resetDraft(f);
		s.purpose = h.purpose === "availability" ? "availability" : "create";
		f.touched = true;
	} else if (s.purpose === "availability" && h.purpose === "create") {
		s.purpose = "create";
		f.touched = true;
	}

	const before = JSON.stringify(s.draft);
	const isAsked = merge(f);
	const isMoved = f.touched || f.changed.size > 0 || JSON.stringify(s.draft) !== before;
	if (isMoved || isAsked) s.dialogue.misses = 0;
	if (isAsked) return;
	if (isMoved) return advance(f);
	// 直前に言い直したことへの «違います»
	if (h.reply === "no" && s.dialogue.restated.length > 0) return retract(f);
	return miss(f);
}

function resetDraft(f: Flow): void {
	const { s } = f;
	const { guestName, guestPhoneE164, isPhoneChecked } = s.draft;
	// 2 件目の予約でも、名前と番号は聞き直さない
	s.draft = {
		...EMPTY_DRAFT,
		guestName,
		guestPhoneE164,
		isPhoneChecked,
		asked: guestName === null ? [] : ["name"],
	};
	s.target = null;
	s.duplicate = "none";
	s.dialogue.pending = [];
	s.dialogue.dateScopes = [];
}

async function answerQuestion(f: Flow): Promise<void> {
	const { question } = f.h;
	const { store } = f.env;
	if (!question) return;
	if (question.kind === "fact") return tell(f, { text: question.answer, speech: question.answer });
	if (question.kind === "unknown") {
		const isNoted = await leaveQuestion(f.s, f.env, f.h.text.raw);
		return tell(f, isNoted ? JA.unknownFact : JA.unknownFactAlone);
	}
	tell(f, hoursWords(store));
}

/** «違います» とだけ言われたら、直前に言い直した項目を聞き直す */
function retract(f: Flow): void {
	const { draft: d, dialogue } = f.s;
	const fields = dialogue.restated;
	dialogue.restated = [];
	if (fields.includes("date")) {
		d.serviceDate = null;
		dialogue.dateScopes = [];
	}
	if (fields.includes("time")) {
		d.minute = null;
		d.timeWords = null;
	}
	if (fields.includes("party")) {
		d.partySize = null;
		d.childCount = null;
	}
	if (fields.includes("name")) {
		d.guestName = null;
		d.asked = d.asked.filter((item) => item !== "name");
	}
	if (fields.includes("date")) return ask(f, { what: "date" }, JA.askDate);
	if (fields.includes("time")) return ask(f, { what: "time" }, JA.askTime);
	if (fields.includes("party")) return ask(f, { what: "party" }, JA.askParty);
	if (fields.includes("name")) return ask(f, { what: "name" }, JA.askName);
	ask(f, { what: "changeWhat" }, JA.whatIsWrong);
}

async function miss(f: Flow): Promise<void> {
	const { dialogue, draft } = f.s;
	dialogue.misses += 1;
	if (dialogue.misses >= MAX_MISSES) {
		return giveUp(f, "callback", null, "お話を聞き取れませんでした。");
	}
	if (dialogue.misses === 1) return tell(f, JA.again);
	// 2 回目は、選べる形・言い方の例に変える
	switch (dialogue.asking.what) {
		case "date":
			return tell(f, JA.againDate);
		case "time": {
			const periods = draft.serviceDate === null ? [] : openPeriods(f.env.store, draft.serviceDate);
			const dinner = periods[periods.length - 1];
			const options = dinner
				? [dinner.startMinute, dinner.startMinute + 120].filter((m) => m <= dinner.lastEntryMinute)
				: [];
			return tell(f, JA.againTime(options));
		}
		case "party":
			return tell(f, JA.againParty);
		default:
			return repeatQuestion(f);
	}
}

/** いま聞いていることを、もう一度聞く */
function repeatQuestion(f: Flow): void {
	const { asking } = f.s.dialogue;
	const { store } = f.env;
	const words = ((): Spoken => {
		switch (asking.what) {
			case "purpose":
				return JA.askPurpose;
			case "date":
				return JA.askDate;
			case "dateCheck":
				return JA.checkDate(asking.options[0]);
			case "dateChoice":
				return JA.chooseDate(asking.options, false);
			case "time":
				return JA.askTime;
			case "timeCheck":
				return JA.checkTime(asking.options[0]);
			case "timeChoice":
				return JA.chooseTime(asking.options);
			case "party":
				return JA.askParty;
			case "partyCheck":
				return JA.checkParty(asking.options[0].partySize, asking.options[0].childCount);
			case "children":
				return JA.askChildren;
			case "childCount":
				return JA.askChildCount;
			case "seat":
				return JA.askSeat(store);
			case "course":
				return JA.askCourse(store, store.ask.course === "required");
			case "courseCheck":
				return asking.options.length === 1
					? JA.checkCourse(store, asking.options[0])
					: JA.chooseCourse(store, asking.options);
			case "name":
				return JA.askName;
			case "nameCheck":
				return JA.checkName(asking.name);
			case "callerPhone":
				return JA.askCallerPhone(f.s.callerPhoneE164!);
			case "phone":
				return JA.askPhone;
			case "phoneCheck":
				return JA.checkPhone(asking.phoneE164);
			case "allergies":
				return JA.askAllergies;
			case "slot": {
				const [first] = asking.options;
				return asking.options.every((o) => o.serviceDate === first.serviceDate)
					? JA.chooseTime([...new Set(asking.options.map((o) => o.minute))])
					: JA.chooseDate([...new Set(asking.options.map((o) => o.serviceDate))], false);
			}
			case "waitlist":
				return JA.askOtherOrWaitlist;
			case "duplicate":
				return JA.askDuplicate;
			case "readback": {
				// 復唱を言い直すと «最後まで話したか» の数え直しになるので、返事だけを促す
				return JA.yesOrNo;
			}
			case "bookAfterAnswer":
				return JA.bookToo;
			case "existing":
				return JA.askChangeOrCancel;
			case "identity":
				return identityQuestion(f.s);
			case "changeWhat":
				return JA.askChange;
			case "messageBody":
				return asking.kind === "sales" ? JA.askSales : JA.askMessage;
			case "messagePhone":
				return JA.askMessagePhone;
			case "lateMinutes":
				return JA.askLateMinutes;
			case "anythingElse":
				return JA.anythingElse;
		}
	})();
	tell(f, words);
}

// ---- 下書きへ入れる ----------------------------------------------------------------

function setServiceDate(f: Flow, date: string, restates: boolean): void {
	const { draft: d, dialogue } = f.s;
	d.serviceDate = date;
	dialogue.dateScopes = [];
	if (restates) f.changed.add("date");
}

/** 聞き取ったことを下書きへ入れる。先に聞き返すことがあれば、聞いて true を返す */
function merge(f: Flow): boolean {
	const { s, h, env } = f;
	const { draft: d } = s;
	const { store } = env;
	const questions: { asking: Asking; words: Spoken }[] = [];

	if (h.date.kind === "value") {
		if (h.date.value !== d.serviceDate) setServiceDate(f, h.date.value, true);
		else f.touched = true;
	} else if (h.date.kind === "ambiguous") {
		const { options, why, scopes = [] } = h.date;
		if (why === "too_wide") {
			if (d.serviceDate !== null && isInScopes(d.serviceDate, scopes)) f.touched = true;
			else {
				// «来週» までは分かった。次の «9 日»«金曜» は、この幅の中で読む
				d.serviceDate = null;
				s.dialogue.dateScopes = scopes;
				questions.push({ asking: { what: "date" }, words: JA.narrowDate });
			}
		} else if ((why === "mismatch" || why === "several") && options.length > 1) {
			questions.push({ asking: { what: "dateChoice", options }, words: JA.chooseDate(options, why === "mismatch") });
		} else questions.push({ asking: { what: "dateCheck", options }, words: JA.checkDate(options[0]) });
	} else if (h.date.kind === "invalid") {
		questions.push({ asking: { what: "date" }, words: h.date.why === "past" ? JA.pastDate : JA.noSuchDate });
	}

	if (h.time.kind === "value") {
		const words = h.time.value;
		// 同じ時刻を言い直しただけなら、決まった値を崩さない
		if (d.minute !== null && minutesOf(words).includes(d.minute)) f.touched = true;
		else {
			d.timeWords = words;
			d.minute = null;
		}
	} else if (h.time.kind === "ambiguous") {
		if (h.time.why === "range") {
			d.timeWords = { ...h.time.options[0], about: "after" };
			d.minute = null;
		} else {
			const periods = d.serviceDate === null ? [] : openPeriods(store, d.serviceDate);
			const minutes = h.time.options
				.map((words) => resolveTime(words, periods, store.slotMinutes))
				.flatMap((r) => (r.kind === "value" ? [r.minute] : []));
			if (minutes.length > 1)
				questions.push({ asking: { what: "timeChoice", options: minutes }, words: JA.chooseTime(minutes) });
			else questions.push({ asking: { what: "time" }, words: JA.askTime });
		}
	}
	if (h.timeShift !== null && h.time.kind === "none") {
		if (d.minute === null) d.minuteShift = h.timeShift;
		else {
			d.minute += h.timeShift;
			f.changed.add("time");
		}
	}

	mergeParty(f, questions);

	if (h.seat.kind === "value") {
		markAsked(d, "seat");
		const seatTypeId = h.seat.value === ANY ? null : h.seat.value;
		if (seatTypeId !== d.seatTypeId) {
			d.seatTypeId = seatTypeId;
			if (seatTypeId !== null) f.changed.add("seat");
		}
		f.touched = true;
	} else if (h.seat.kind === "ambiguous") questions.push({ asking: { what: "seat" }, words: JA.askSeat(store) });
	else if (h.seat.kind === "invalid") {
		// «個室はいりません»«カウンターは避けたい»。残りのどれがよいかは言っていないので、選ばない
		const refused = h.seat.refused ?? [];
		if (d.seatTypeId !== null && refused.includes(d.seatTypeId)) d.seatTypeId = null;
		if (/嫌|いや|避け|さけ|苦手|だめ|駄目|以外|無理|ng/.test(h.text.plain))
			addRequest(f, NOTES.avoidsSeat(store, refused));
		markAsked(d, "seat");
		f.touched = true;
	}

	if (h.course.kind === "value") {
		const courseId = h.course.value === NO_COURSE ? null : h.course.value;
		if (courseId === null && store.ask.course === "required") {
			questions.push({ asking: { what: "course" }, words: JA.askCourse(store, true) });
		} else {
			markAsked(d, "course");
			if (courseId !== d.courseId || courseId === null) f.changed.add("course");
			d.courseId = courseId;
		}
	} else if (h.course.kind === "ambiguous") {
		const { options } = h.course;
		questions.push({
			asking: { what: "courseCheck", options },
			words: options.length === 1 ? JA.checkCourse(store, options[0]) : JA.chooseCourse(store, options),
		});
	} else if (h.course.kind === "invalid") {
		const refused = h.course.refused ?? [];
		const { what } = s.dialogue.asking;
		const isChosen = d.courseId !== null && refused.includes(d.courseId);
		if (isChosen) d.courseId = null;
		// «8 品はやめて»«3 品のコースで»。代わりを決めずに、登録のある中から選んでもらう
		if (isChosen || h.course.why === "unknown" || what === "course" || what === "courseCheck") {
			d.asked = d.asked.filter((item) => item !== "course");
			questions.push({
				asking: { what: "course" },
				words: JA.askCourse(store, store.ask.course === "required"),
			});
		} else f.touched = true;
	}

	if (h.name && h.name.isKnown && h.name.name !== d.guestName) setName(f, h.name.name);
	if (h.phone.kind === "value" && h.phone.value !== d.guestPhoneE164) {
		d.guestPhoneE164 = h.phone.value;
		// 発信者の番号と同じなら、聞き違いではない
		d.isPhoneChecked = h.phone.value === s.callerPhoneE164;
		f.touched = true;
	} else if (h.phone.kind === "invalid") questions.push({ asking: { what: "phone" }, words: phoneProblem(h) });

	mergeAllergies(f);
	if (h.wish !== null) addRequest(f, h.wish);

	if (questions.length === 0) return false;
	const [first, ...later] = questions;
	s.dialogue.pending = [...s.dialogue.pending, ...later.map((q) => q.asking)];
	restate(f);
	ask(f, first.asking, first.words);
	return true;
}

/** 約束できない希望を控える。もう控えてあれば何も言わない */
function addRequest(f: Flow, request: string): void {
	const { draft: d } = f.s;
	if (d.requests.includes(request)) return;
	d.requests = [...d.requests, request];
	tell(f, JA.noted);
}

function mergeAllergies(f: Flow): void {
	const { draft: d } = f.s;
	const { allergies } = f.h;
	if (!allergies) return;
	const { items, cleared = [], isUnsure = false } = allergies;
	// «えびじゃなくてかにです»«卵は大丈夫でした»。前の控えに «無い» と言われただけでは消さない
	// （«ほかにはありません» かもしれない）
	d.allergies = d.allergies.filter((item) => !cleared.includes(item));
	const added = items.filter((item) => !d.allergies.includes(item));
	// 控えてある品をもう一度言っただけでも、聞き取れている
	if (items.length > 0 || cleared.length > 0) f.touched = true;
	if (added.length > 0) {
		d.allergies = [...d.allergies, ...added];
		tell(f, JA.allergyNoted(added));
	}
	const isNoted = d.requests.includes(NOTES.allergyUnsure);
	if (isUnsure && !isNoted) {
		d.requests = [...d.requests, NOTES.allergyUnsure];
		tell(f, JA.allergyUnsure);
	} else if (!isUnsure && isNoted) d.requests = d.requests.filter((request) => request !== NOTES.allergyUnsure);
	markAsked(d, "allergies");
}

function mergeParty(f: Flow, questions: { asking: Asking; words: Spoken }[]): void {
	const { s, h, env } = f;
	const { draft: d } = s;
	const setParty = (partySize: number, childCount: number | null) => {
		if (partySize === d.partySize && childCount === d.childCount) {
			f.touched = true;
			return;
		}
		d.partySize = partySize;
		d.childCount = childCount;
		f.changed.add("party");
	};
	if (h.party.kind === "value") {
		const said = h.party.value;
		if (said.kind === "total") {
			// 人数だけ言い直したときは、前に聞いた子どもの数を残す
			const kept = d.childCount !== null && d.childCount < said.partySize ? d.childCount : null;
			setParty(said.partySize, said.childCount ?? kept);
		} else if (said.kind === "delta") {
			if (d.partySize === null) d.partyDelta = said.by;
			else setParty(Math.max(1, d.partySize + said.by), d.childCount);
		} else if (d.partySize === null) {
			d.childCount = said.childCount;
			f.touched = true;
		} else {
			const { what } = s.dialogue.asking;
			const isIncluded = what === "children" || what === "childCount" || d.childCount !== null || said.childCount === 0;
			const { partySize } = d;
			if (isIncluded && said.childCount < partySize) setParty(partySize, said.childCount);
			else {
				// 途中で «子どもが 1 人います» と言われたとき、数に入っているかは分からない
				const options = [
					{ partySize, childCount: said.childCount },
					{ partySize: partySize + said.childCount, childCount: said.childCount },
				].filter((o) => o.childCount < o.partySize);
				questions.push({
					asking: { what: "partyCheck", options },
					words: JA.checkParty(options[0].partySize, options[0].childCount),
				});
			}
		}
	} else if (h.party.kind === "ambiguous") {
		const totals = h.party.options.flatMap((o) => (o.kind === "total" ? [o] : []));
		const biggest = totals[totals.length - 1];
		if (h.party.why === "range" && totals.length > 0) {
			// «4、5 人»«4 人以上» は多いほうで席を見る。足りないほうへ外すと、当日座れない
			setParty(biggest.partySize, null);
			f.changed.delete("party");
			f.touched = true;
			// 多すぎれば、この後で店の人へ回す
			if (biggest.partySize <= env.store.maxParty) tell(f, JA.rangeParty(biggest.partySize));
		} else if ((h.party.why === "with_children" || h.party.why === "with_speaker") && totals.length > 0) {
			const isWithChildren = h.party.why === "with_children";
			const options = totals.map((o) => ({
				partySize: o.partySize,
				childCount: isWithChildren ? (o.childCount ?? 0) : o.childCount,
			}));
			questions.push({
				asking: { what: "partyCheck", options },
				words: JA.checkParty(options[0].partySize, options[0].childCount),
			});
		} else questions.push({ asking: { what: "party" }, words: JA.againParty });
	} else if (h.party.kind === "invalid") questions.push({ asking: { what: "party" }, words: JA.againParty });
}

/** この発言で決まったことを言い直す */
function restate(f: Flow): void {
	const { s, env, changed } = f;
	const { draft: d } = s;
	const facts: RestatedFacts = {};
	if (changed.has("date") && d.serviceDate !== null) facts.date = d.serviceDate;
	if (changed.has("time") && d.minute !== null) facts.minute = d.minute;
	if (changed.has("party") && d.partySize !== null) facts.party = { partySize: d.partySize, childCount: d.childCount };
	if (changed.has("seat") && d.seatTypeId !== null) facts.seat = d.seatTypeId;
	if (changed.has("course")) facts.course = d.courseId;
	if (changed.has("name") && d.guestName !== null) facts.name = d.guestName;
	if (Object.keys(facts).length > 0) s.dialogue.restated = [...changed];
	else if (f.touched) s.dialogue.restated = [];
	changed.clear();
	tell(f, JA.restate(facts, env.store));
}

// ---- 次にすること ------------------------------------------------------------------

async function advance(f: Flow): Promise<void> {
	const { s } = f;
	if (s.purpose === "change" || s.purpose === "cancel") {
		if (!(await findTarget(f))) return;
		if (s.purpose === "cancel") return startReadback(f);
	}
	if (s.purpose === "waitlist") return advanceWaitlist(f);
	return advanceBooking(f);
}

/** 後に回した確かめごと。もう決まったものは飛ばす */
function askPending(f: Flow): boolean {
	const { dialogue, draft: d } = f.s;
	while (dialogue.pending.length > 0) {
		const [next, ...rest] = dialogue.pending;
		dialogue.pending = rest;
		const isSettled =
			(next.what === "partyCheck" && f.changed.has("party")) ||
			((next.what === "dateCheck" || next.what === "dateChoice") && f.changed.has("date")) ||
			((next.what === "time" || next.what === "timeCheck" || next.what === "timeChoice") &&
				(d.minute !== null || d.timeWords !== null)) ||
			(next.what === "party" && d.partySize !== null) ||
			(next.what === "phone" && d.guestPhoneE164 !== null) ||
			((next.what === "courseCheck" || next.what === "course") && d.asked.includes("course"));
		if (isSettled) continue;
		restate(f);
		f.s.dialogue.asking = next;
		repeatQuestion(f);
		return true;
	}
	return false;
}

/** 日付と時刻を決める。聞くことが残っていれば、聞いて false を返す */
function settleWhen(f: Flow, needsTime: boolean): boolean {
	const { s, env, changed } = f;
	const { draft: d } = s;
	const { store } = env;
	const clock = voiceClock(env.nowMs, store);
	const stop = (asking: Asking, words: Spoken): false => {
		restate(f);
		ask(f, asking, words);
		return false;
	};
	if (d.serviceDate === null) {
		const isBlank = d.timeWords === null && d.minute === null && d.partySize === null;
		return stop({ what: "date" }, isBlank ? JA.askDateTime : JA.askDate);
	}
	const lastDate = addDays(clock.serviceDate, store.maxDaysAhead);
	if (d.serviceDate > lastDate) {
		d.serviceDate = null;
		return stop({ what: "date" }, JA.tooFar(lastDate));
	}
	const periods = openPeriods(store, d.serviceDate);
	if (periods.length === 0) {
		const closed = d.serviceDate;
		const near = openDaysNear(store, closed, clock.serviceDate);
		d.serviceDate = null;
		changed.delete("date");
		return stop(near.length > 0 ? { what: "dateChoice", options: near } : { what: "date" }, JA.closedDay(closed, near));
	}
	if (d.minute !== null || !needsTime) return true;
	if (d.timeWords === null) return stop({ what: "time" }, JA.askTime);
	const resolved = resolveTime(d.timeWords, periods, store.slotMinutes);
	d.timeWords = null;
	if (resolved.kind === "value") {
		d.minute = resolved.minute;
		changed.add("time");
		return true;
	}
	if (resolved.kind === "ambiguous") {
		const { options } = resolved;
		return options.length === 1
			? stop({ what: "timeCheck", options }, JA.checkTime(options[0]))
			: stop({ what: "timeChoice", options }, JA.chooseTime(options));
	}
	const last = [...periods].sort((a, b) => b.lastEntryMinute - a.lastEntryMinute)[0];
	const isJustAfter =
		resolved.guess > last.lastEntryMinute && resolved.guess <= Math.max(last.endMinute, last.lastEntryMinute + 120);
	return isJustAfter
		? stop({ what: "timeCheck", options: [last.lastEntryMinute] }, JA.lastEntry(last.lastEntryMinute))
		: stop({ what: "time" }, JA.outsideHours(d.serviceDate, periods));
}

async function advanceBooking(f: Flow): Promise<void> {
	const { s, env } = f;
	const { draft: d } = s;
	const { store } = env;
	const isChange = s.purpose === "change";
	if (askPending(f)) return;
	if (isChange && s.target) {
		const target = s.target;
		const isSame =
			d.timeWords === null &&
			d.minute === target.minute &&
			d.serviceDate === target.serviceDate &&
			d.partySize === target.partySize &&
			(d.childCount ?? 0) === target.childCount &&
			d.seatTypeId === target.seatTypeId &&
			d.courseId === target.courseId &&
			d.guestName === target.guestName &&
			d.guestPhoneE164 === target.guestPhoneE164 &&
			d.allergies.length === target.allergies.length &&
			(d.requests.length === 0 ? null : d.requests.join("、")) === target.request;
		if (isSame) {
			const isRetry = s.dialogue.asking.what === "changeWhat";
			f.changed.clear();
			return ask(f, { what: "changeWhat" }, isRetry ? JA.nothingChanged : JA.askChange);
		}
	}
	if (!settleWhen(f, true)) return;
	if (d.partySize === null) {
		restate(f);
		return ask(f, { what: "party" }, JA.askParty);
	}
	if (d.partySize > store.maxParty) {
		restate(f);
		return handOff(f, {
			kind: "large_party",
			line: JA.largeParty,
			isUrgent: false,
			body: `${d.partySize}名様のご相談です。`,
		});
	}
	if (s.purpose === "availability") return answerAvailability(f);

	restate(f);
	const hold = await ensureHold(s, env);
	if (hold.status === "down") return handOff(f, { kind: "callback", line: JA.systemDown, isUrgent: true });
	if (hold.status === "refused") return refuse(f, hold.refusal, hold.wasLost);
	if (isChange) return startReadback(f);
	if (await askDuplicate(f)) return;
	const [next] = missingItems(d, store);
	if (next === undefined) return startReadback(f);
	if (next === "phone") return askForPhone(f);
	return ask(f, { what: next }, itemQuestion(next, s, store));
}

function askForPhone(f: Flow): void {
	const { callerPhoneE164 } = f.s;
	ask(f, { what: callerPhoneE164 === null ? "phone" : "callerPhone" }, itemQuestion("phone", f.s, f.env.store));
}

async function answerAvailability(f: Flow): Promise<void> {
	const { s, env } = f;
	const slot = slotOf(s.draft)!;
	restate(f);
	let answer;
	try {
		answer = await env.ledger.checkAvailability({ slot, changingReservationId: null });
	} catch {
		return handOff(f, { kind: "callback", line: JA.systemDown, isUrgent: false });
	}
	s.outcome ??= "info";
	if (answer.status === "available") return ask(f, { what: "bookAfterAnswer" }, JA.available(slot, slot.partySize));
	// 代わりの枠を選んだら、そのまま予約へ進む
	s.purpose = "create";
	return refuse(f, answer, false);
}

/** 枠が取れなかったとき。理由に合わせて、代わりを挙げるか人へ回す */
async function refuse(f: Flow, refusal: SlotRefusal, wasLost: boolean): Promise<void> {
	const { s, env } = f;
	const { draft: d } = s;
	const { store } = env;
	const asked: SlotOffer = { serviceDate: d.serviceDate!, minute: d.minute!, seatTypeId: d.seatTypeId };
	const { alternatives } = refusal;
	const reason: RejectReason = refusal.reason;
	if (reason === "too_late")
		return handOff(f, {
			kind: "last_minute",
			line: JA.lastMinute,
			isUrgent: true,
			body: "お時間の近いご予約のご希望です。",
		});
	if (reason === "party_out_of_range") return handOff(f, { kind: "large_party", line: JA.largeParty, isUrgent: false });
	if (reason === "web_closed") return handOff(f, { kind: "callback", line: JA.receptionStopped, isUrgent: false });
	if (reason === "course_unavailable" || reason === "course_cutoff" || reason === "course_sold_out") {
		d.courseId = null;
		d.asked = d.asked.filter((item) => item !== "course");
		return ask(f, { what: "course" }, JA.courseRefused);
	}
	if (reason === "too_far") {
		d.serviceDate = null;
		return ask(f, { what: "date" }, JA.tooFar(addDays(voiceClock(env.nowMs, store).serviceDate, store.maxDaysAhead)));
	}
	if (alternatives.length > 0) {
		const words = wasLost ? JA.lostSlot(alternatives, asked, store) : JA.fullWithOffers(alternatives, asked, store);
		return ask(f, { what: "slot", options: alternatives }, words);
	}
	if (reason === "closed_day") {
		d.serviceDate = null;
		return ask(f, { what: "date" }, JA.closedDay(asked.serviceDate, []));
	}
	if (!isFullReason(reason)) {
		d.minute = null;
		return ask(f, { what: "time" }, JA.outsideHours(asked.serviceDate, openPeriods(store, asked.serviceDate)));
	}
	if (s.purpose === "change") tell(f, JA.keptAsIs);
	return ask(f, { what: "waitlist" }, JA.fullNoOffer(asked.serviceDate));
}

/** 同じ番号・同じ日の予約がもうあれば、追加か変更かを聞く */
async function askDuplicate(f: Flow): Promise<boolean> {
	const { s, env } = f;
	const { draft: d } = s;
	const phoneE164 = d.guestPhoneE164 ?? s.callerPhoneE164;
	const key = `duplicate:${phoneE164}:${d.serviceDate}`;
	if (phoneE164 === null || s.duplicate === "separate" || d.asked.includes(key)) return false;
	const same = await findDuplicate(s, env);
	if (same === "down") {
		// 確かめられないまま二重に取らない
		await handOff(f, { kind: "callback", line: JA.systemDown, isUrgent: true });
		return true;
	}
	markAsked(d, key);
	if (same === null) {
		s.duplicate = "none";
		return false;
	}
	s.duplicate = "unresolved";
	ask(f, { what: "duplicate" }, JA.askDuplicate);
	return true;
}

async function startReadback(f: Flow): Promise<void> {
	const { s, env } = f;
	const kind = s.purpose === "cancel" ? "cancel" : s.purpose === "change" ? "change" : "create";
	const prepared = prepareReadback(s, env, kind);
	// ここへ来るときは項目がそろっている。そろっていなければ会話の作りの誤り
	if (!prepared) throw new Error("READBACK_INCOMPLETE");
	s.dialogue.restated = [];
	s.dialogue.misses = 0;
	ask(f, { what: "readback" }, prepared.words);
}

async function commit(f: Flow, readbackId: string): Promise<void> {
	const { s, env } = f;
	const { kind } = latestReadback(s)!;
	const result = await commitReadback(s, env, kind, readbackId);
	switch (result.status) {
		case "written": {
			const { answer, booking } = result;
			const isRequest = answer.status === "requested";
			if (kind === "create") tell(f, isRequest ? JA.requested(booking) : JA.booked(booking, answer.code));
			else if (kind === "change") tell(f, isRequest ? JA.changeRequested : JA.changed(booking));
			else tell(f, isRequest ? JA.cancelRequested : JA.cancelled);
			s.purpose = null;
			return ask(f, { what: "anythingElse" }, JA.anythingElse);
		}
		case "dry_run":
			s.purpose = null;
			s.outcome = "info";
			tell(f, JA.dryRun);
			return ask(f, { what: "anythingElse" }, JA.anythingElse);
		case "unknown":
			tell(f, result.isNoted ? JA.unconfirmed : JA.unconfirmedAlone);
			return endCall(f.s, f.env, "error");
		case "refused": {
			if (result.reason === "deadline_passed")
				return handOff(f, { kind: "callback", line: JA.deadlinePassed, isUrgent: true });
			if (result.reason === "already_changed" || result.reason === "not_found") {
				return handOff(f, { kind: "callback", line: JA.alreadyChanged, isUrgent: true });
			}
			return advance(f);
		}
		case "gate": {
			// 話している間に枠が切れた。取り直して、復唱からやり直す
			const isHoldOnly = result.reasons.every((reason) => reason.startsWith("hold_"));
			if (isHoldOnly) return advance(f);
			return handOff(f, {
				kind: "callback",
				line: null,
				isUrgent: false,
				body: "ご予約の内容を確かめきれませんでした。",
			});
		}
	}
}

// ---- 変更・取消の相手を探す ----------------------------------------------------------

/**
 * «9 日の 7 時に予約した佐藤ですが、8 時に変えて» を、探す手がかりと変えたい中身に分ける。
 * «予約» と言わない «9 日の 7 時を 8 時に» も、«を・から» の前を元の予約とみなす。
 */
function splitChange(text: SpeechText): { who: SpeechText; what: SpeechText } | null {
	const m =
		/^(.*予約)(?:を(?!し)|の(?!変更)|なん|した|して(?:い)?(?:る|た|ます)|している|が|は|、)(.*)$/.exec(text.raw) ??
		/^(.*[日時分半曜])(?:から|を)(.+)$/.exec(text.raw);
	if (m) return { who: readSpeech(m[1]), what: readSpeech(m[2]) };
	// «9 日の 7 時に行けなくなったので、8 時に変えて»。«1 人来られなくなって» は人数の話なので分けない
	const lost = PARTY_CHANGE.test(text.plain) ? null : CANNOT_COME.exec(text.raw);
	const rest =
		lost &&
		text.raw
			.slice(lost.index + lost[0].length)
			.replace(/^(?:ました|った|って|しまっ?|た|て)*(?:ので|んで|から|けど|、)*/, "");
	return lost && rest ? { who: readSpeech(text.raw.slice(0, lost.index)), what: readSpeech(rest) } : null;
}

/** keepsEvidence は、«9 日に予約した佐藤ですが» と先に言われていて、いま «変更です» と答えたとき */
async function startFinding(f: Flow, purpose: "change" | "cancel", keepsEvidence = false): Promise<void> {
	const { s, h, env } = f;
	s.purpose = purpose;
	const isAllowed = purpose === "change" ? env.store.allowChange : env.store.allowCancel;
	if (!isAllowed) {
		const line = purpose === "change" ? JA.changeNotAccepted : JA.cancelNotAccepted;
		return handOff(f, {
			kind: "callback",
			line,
			isUrgent: false,
			body: purpose === "change" ? "ご予約の変更のご希望です。" : "ご予約の取消のご希望です。",
		});
	}
	// この通話で取ったばかりの予約なら、本人と分かっている
	const isKnown = s.target !== null && s.written.some((w) => w.reservationId === s.target!.id);
	if (!isKnown) s.target = null;
	if (!keepsEvidence) s.evidence = NO_EVIDENCE;
	s.draft = { ...EMPTY_DRAFT };
	s.dialogue.dateScopes = [];
	const ctx: HearContext = {
		store: env.store,
		nowMs: env.nowMs,
		asking: "purpose",
		near: isKnown ? s.target!.serviceDate : s.evidence.serviceDate,
	};
	if (purpose === "cancel") {
		// «9 日行けなくなりました» の 9 日は «だめな日» ではなく、取り消す予約の日
		const said = CANNOT_COME.test(h.text.raw) ? hear(h.text.raw.replace(CANNOT_COME, "、"), ctx) : h;
		if (!isKnown) collectEvidence(f, said, h.text);
		return advance(f);
	}
	const split = splitChange(h.text);
	if (split && !isKnown) {
		collectEvidence(f, hear(split.who, ctx), h.text);
		f.h = hear(split.what, ctx);
	} else {
		f.h = hear(h.text, ctx);
		// «9 日、1 人減ります»«7 時のを 30 分遅く»。増減やずらしだけを言う人の日時は、元の予約のこと
		const isRelative = h.timeShift !== null || (h.party.kind === "value" && h.party.value.kind === "delta");
		if (!isKnown) {
			collectEvidence(f, isRelative ? h : { ...h, date: { kind: "none" }, time: { kind: "none" } }, h.text);
			if (isRelative) f.h = { ...f.h, date: { kind: "none" }, time: { kind: "none" } };
		}
	}
	f.h.name = null;
	f.h.phone = { kind: "none" };
	if (isKnown) s.draft = overlayChanges(s.draft, s.target!);
	if (merge(f)) return;
	return advance(f);
}

/** «27 日»。«3 日後» や «明日» は 1 日に決まる */
const DAY_ONLY = /\d日(?!後|間|以|前)|^、?\d{1,2}(?:$|[、。]|です)/;
const SAYS_MORE_THAN_DAY = /月|週|曜|\/|今日|明日|あした|あさって|明後日|翌/;

function collectEvidence(f: Flow, h: Hearing, whole: SpeechText): void {
	const { s } = f;
	const name =
		h.name ?? hearName(whole) ?? (s.dialogue.asking.what === "identity" ? hearName(whole, { isAsked: true }) : null);
	const code = hearBookingCode(whole);
	// «来週の予約です» → «金曜です»
	const isDayOnly =
		h.date.kind === "value" &&
		s.dialogue.dateScopes.length === 0 &&
		DAY_ONLY.test(whole.plain) &&
		!SAYS_MORE_THAN_DAY.test(whole.plain);
	if (h.date.kind === "ambiguous" && h.date.why === "too_wide") s.dialogue.dateScopes = h.date.scopes ?? [];
	else if (h.date.kind === "value") s.dialogue.dateScopes = [];
	s.evidence = {
		code: code ?? s.evidence.code,
		phoneE164: h.phone.kind === "value" ? h.phone.value : s.evidence.phoneE164,
		serviceDate: h.date.kind === "value" ? h.date.value : s.evidence.serviceDate,
		isDayOnly: h.date.kind === "value" ? isDayOnly : s.evidence.isDayOnly,
		minutes: h.time.kind === "value" ? minutesOf(h.time.value) : s.evidence.minutes,
		guestName: name?.name ?? s.evidence.guestName,
	};
}

async function handOffUnidentified(f: Flow): Promise<false> {
	const what = f.s.purpose === "cancel" ? "取消" : "変更";
	await handOff(f, {
		kind: "callback",
		line: JA.identityLocked,
		isUrgent: false,
		body: `ご予約の${what}のご希望ですが、本人と確かめられませんでした。`,
	});
	return false;
}

/** 相手の予約を 1 つに決める。決まらなければ、聞いて false を返す */
async function findTarget(f: Flow): Promise<boolean> {
	const { s, env } = f;
	if (s.target) return true;
	const found = await identifyBooking(s, env);
	if (found === "need_evidence" || found === "many") {
		s.dialogue.identityAsks += 1;
		// 聞き続けても決まらない人を、同じ質問で引き止めない
		if (s.dialogue.identityAsks > MAX_IDENTITY_ASKS) return handOffUnidentified(f);
	}
	switch (found) {
		case "found":
			if (s.purpose === "change") s.draft = overlayChanges(s.draft, s.target!);
			return true;
		case "need_evidence":
			ask(f, { what: "identity" }, identityQuestion(s));
			return false;
		case "many":
			ask(f, { what: "identity" }, JA.askWhichBooking);
			return false;
		case "failed":
			tell(f, JA.identityFailed);
			// 違う番号から掛けている人には、そろえてほしいものを伝える
			ask(f, { what: "identity" }, JA.askIdentityAll);
			return false;
		case "locked":
			return handOffUnidentified(f);
		case "down":
			await handOff(f, { kind: "callback", line: JA.systemDown, isUrgent: true });
			return false;
	}
}

// ---- キャンセル待ち ----------------------------------------------------------------

async function advanceWaitlist(f: Flow): Promise<void> {
	const { s, env } = f;
	const { draft: d } = s;
	if (!settleWhen(f, d.timeWords !== null)) return;
	if (d.partySize === null) {
		restate(f);
		return ask(f, { what: "party" }, JA.askParty);
	}
	restate(f);
	if (d.guestName === null && !d.asked.includes("name")) return ask(f, { what: "name" }, JA.askName);
	if (d.guestPhoneE164 === null) {
		return askForPhone(f);
	}
	const periods = openPeriods(env.store, d.serviceDate!);
	const first = Math.min(...periods.map((p) => p.startMinute));
	const last = Math.max(...periods.map((p) => p.lastEntryMinute));
	try {
		await env.ledger.addToWaitlist({
			callId: s.callId,
			serviceDate: d.serviceDate!,
			fromMinute: d.minute === null ? first : Math.max(first, d.minute - 60),
			toMinute: d.minute === null ? last : Math.min(last, d.minute + 60),
			partySize: d.partySize,
			guestName: d.guestName,
			phoneE164: d.guestPhoneE164,
		});
	} catch {
		return handOff(f, { kind: "callback", line: JA.systemDown, isUrgent: false, body: "キャンセル待ちのご希望です。" });
	}
	await dropHold(s, env);
	s.outcome = "waitlisted";
	s.purpose = null;
	tell(f, JA.waitlisted(d.serviceDate!, d.partySize));
	return ask(f, { what: "anythingElse" }, JA.anythingElse);
}

/** 会話の記録を読める形にする（試用の画面・テストの失敗の表示） */
export function transcript(s: VoiceSession): string {
	return s.turns
		.map((t) => `${t.speaker === "ai" ? "AI" : "客"}${t.isInterrupted ? "（途中）" : ""}: ${t.text}`)
		.join("\n");
}
