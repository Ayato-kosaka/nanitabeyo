/**
 * #2194 確定の関所。
 *
 * 【設計】
 * - 電話で受けた予約の作成・変更・取消は、**必ずこの関数が通したものだけ** を台帳へ書く。
 *   規則の会話も音声モデルも、ここを通らずに確定する道を持たない。モデルに任せるのは
 *   聞き取りと言い回しだけで、«確定してよいか» は任せない。
 * - 条件は 1 つでも欠ければ拒む。欠けたものは全部返す（何が足りなかったかを通話の記録に残すため）。
 * - 復唱の文はサーバーが作るが、音声モデルは言い換えることがある。だから «読ませた文» ではなく
 *   **実際に話した文字起こし** に、日付・時刻・人数・番号が正しく入っているかを確かめる。
 */
import { addDays } from "../serviceDate";
import { hear, type HearContext } from "./hear";
import { dateMentions, voiceClock } from "./hearDate";
import { lastFour } from "./hearContact";
import { hearParty } from "./hearParty";
import { hearReply } from "./hearPurpose";
import { minutesOf, timeMentions } from "./hearTime";
import { blank, digitRuns, readSpeech, type Span, type SpeechText } from "./text";
import type { BookingSnapshot, Readback, ReadbackKind, VoiceHold, VoiceSlot, VoiceStore, VoiceTurn } from "./types";

export const GATE_REASONS = [
	/** 復唱していない */
	"no_readback",
	/** 前の復唱の ID が渡された */
	"stale_readback",
	/** 復唱の後に、下書きが変わった */
	"draft_changed",
	/** 仮押さえが無い・切れた・中身が違う */
	"hold_missing",
	"hold_expired",
	"hold_mismatch",
	/** 復唱を最後まで話していない */
	"not_spoken",
	/** 話した数字が、予約の中身と違う */
	"misread",
	/** 復唱の後に返事が無い */
	"no_answer",
	/** 返事が «はい» かどうか分からない */
	"not_yes",
	/** «違います» と言われた */
	"said_no",
	/** 復唱の後に、違う日付・時刻・人数を話した。客がどちらに «はい» と言ったか分からない */
	"contradicted",
	/** 返事の中で、何かを変えようとしている */
	"answer_changes",
	/** 本人と確かめていない（変更・取消） */
	"identity_not_verified",
	/** 同じ人の同じ日の予約を、追加か変更か確かめていない */
	"duplicate_unresolved",
	/** 前の書き込みの結果が分からないまま */
	"previous_uncertain",
	/** 店が受けない設定 */
	"not_allowed",
	"party_too_large",
	"call_ended",
] as const;
export type GateReason = (typeof GATE_REASONS)[number];

export type GateInput = {
	kind: ReadbackKind;
	readbackId: string;
	store: VoiceStore;
	nowMs: number;
	/** いまの下書きから作り直した中身。足りない項目があれば null */
	current: BookingSnapshot | null;
	readbacks: readonly Readback[];
	hold: VoiceHold | null;
	turns: readonly VoiceTurn[];
	/** 変更・取消の相手を、本人と確かめたか */
	isIdentified: boolean;
	duplicate: "none" | "unresolved" | "separate";
	isUncertain: boolean;
	isEnded: boolean;
};

export type GateResult =
	| { ok: true; readback: Readback; acceptedSeq: number }
	| { ok: false; reasons: readonly GateReason[]; readback: Readback | null };

const SLOT_KEYS = ["serviceDate", "minute", "partySize", "childCount", "seatTypeId", "courseId"] as const;

export function isSameSlot(a: VoiceSlot, b: VoiceSlot): boolean {
	return SLOT_KEYS.every((key) => a[key] === b[key]);
}

export function isSameBooking(a: BookingSnapshot, b: BookingSnapshot): boolean {
	return (
		isSameSlot(a, b) &&
		a.guestName === b.guestName &&
		a.guestPhoneE164 === b.guestPhoneE164 &&
		a.request === b.request &&
		a.allergies.length === b.allergies.length &&
		a.allergies.every((item, i) => item === b.allergies[i])
	);
}

/**
 * 復唱への返事。日付や人数を添えた «はい、7 時で» は、復唱と同じ中身なら «はい» とみなす。
 * 1 つでも違えば change（«はい、あ、やっぱり 8 時»）
 */
export function judgeAnswer(
	answer: string,
	about: { snapshot: BookingSnapshot; store: VoiceStore; nowMs: number },
): "yes" | "no" | "change" | "unclear" {
	const { snapshot, store, nowMs } = about;
	const text = readSpeech(answer);
	const ctx: HearContext = { store, nowMs, asking: "readback", near: snapshot.serviceDate };
	const h = hear(text, ctx);
	const spans: Span[] = [];
	const differs = ((): boolean => {
		if (h.date.kind === "value") {
			if (h.date.value !== snapshot.serviceDate) return true;
			spans.push(...h.date.spans);
		} else if (h.date.kind !== "none") {
			if (h.date.kind === "invalid" || !h.date.options.includes(snapshot.serviceDate)) return true;
			spans.push(...h.date.spans);
		}
		if (h.time.kind === "value") {
			if (!minutesOf(h.time.value).includes(snapshot.minute)) return true;
			spans.push(...h.time.spans);
		} else if (h.time.kind !== "none") return true;
		if (h.timeShift !== null) return true;
		if (h.party.kind === "value") {
			const said = h.party.value;
			if (said.kind === "delta") return true;
			if (said.kind === "children" && said.childCount !== snapshot.childCount) return true;
			if (said.kind === "total") {
				if (said.partySize !== snapshot.partySize) return true;
				if (said.childCount !== null && said.childCount !== snapshot.childCount) return true;
			}
			spans.push(...h.party.spans);
		} else if (h.party.kind !== "none") return true;
		if (h.phone.kind === "value") {
			if (h.phone.value !== snapshot.guestPhoneE164) return true;
			spans.push(...h.phone.spans);
		} else if (h.phone.kind !== "none") return true;
		if (h.seat.kind !== "none" && (h.seat.kind !== "value" || h.seat.value !== snapshot.seatTypeId)) return true;
		if (h.course.kind !== "none" && (h.course.kind !== "value" || h.course.value !== (snapshot.courseId ?? "none")))
			return true;
		if (h.name !== null && h.name.name !== snapshot.guestName) return true;
		return h.wish !== null || (h.allergies !== null && h.allergies.items.length > 0) || h.allergies?.isSevere === true;
	})();
	if (differs) return "change";
	const words = blank(text.plain, spans).replace(/、(?:の|に|で)(?=、|お願い|大丈夫|$)/g, "、");
	const reply = hearReply(words);
	if (h.purpose === "cancel" || h.purpose === "human") return "change";
	return reply === "none" ? "unclear" : reply;
}

type ReadbackFacts = {
	snapshot: BookingSnapshot;
	before: BookingSnapshot | null;
	store: VoiceStore;
	nowMs: number;
	kind: ReadbackKind;
};

/** 名前・要望の中の数字（«20 時までに»）は予約の数字ではないので、先に外す */
function withoutQuotes(spoken: string, { snapshot, before }: ReadbackFacts): SpeechText {
	const quoted = [snapshot, ...(before ? [before] : [])].flatMap((b) => [b.request, b.guestName, ...b.allergies]);
	return readSpeech(
		quoted.reduce<string>((rest, words) => (words ? rest.split(words).join("") : rest), spoken.normalize("NFKC")),
	);
}

/** 復唱の後の AI の発言に、復唱と違う日付・時刻・人数が混じっているか */
export function contradicts(spoken: string, about: ReadbackFacts): boolean {
	if (isSpokenCorrectly(spoken, about)) return false;
	const { snapshot, store, nowMs } = about;
	const text = withoutQuotes(spoken, about);
	const dates = dateMentions(text, voiceClock(nowMs, store));
	if (dates.some((d) => !d.dates.includes(snapshot.serviceDate))) return true;
	if (timeMentions(text).some((m) => !minutesOf(m.value).includes(snapshot.minute))) return true;
	const party = hearParty(text);
	return (
		party.kind !== "none" &&
		(party.kind !== "value" || party.value.kind !== "total" || party.value.partySize !== snapshot.partySize)
	);
}

/**
 * 実際に話した文字起こしに、復唱の中身が正しく入っているか。
 *
 * 書いてある数字は **全部** が正しくなければならない。«9 日ですね。あ、10 日» のような言い間違いが
 * 1 つでも混じれば、客がどちらに «はい» と言ったか分からない。
 */
export function isSpokenCorrectly(spoken: string, about: ReadbackFacts): boolean {
	const { snapshot, before, store, nowMs, kind } = about;
	const text = withoutQuotes(spoken, about);
	const clock = voiceClock(nowMs, store);
	const bookings = [...(before ? [before] : []), snapshot];

	// 日付が変わった後の枠は、営業日と暦の日の両方を言う
	const datesOf = (b: BookingSnapshot) =>
		b.minute < 1440 ? [b.serviceDate] : [b.serviceDate, addDays(b.serviceDate, 1)];
	const dates = dateMentions(text, clock);
	if (!dates.every((d) => d.dates.length === 1 && bookings.some((b) => datesOf(b).includes(d.dates[0])))) return false;
	if (!bookings.every((b) => dates.some((d) => d.dates[0] === b.serviceDate))) return false;

	const times = timeMentions(text).map((m) => minutesOf(m.value));
	if (!times.every((minutes) => bookings.some((b) => minutes.includes(b.minute)))) return false;
	if (!bookings.every((b) => times.some((minutes) => minutes.includes(b.minute)))) return false;

	// 変更は «前を後に» の順で言う。最後の人数が、後の人数でなければならない
	const parts = before ? text.plain.split(/予約を/) : [text.plain];
	if (before && parts.length < 2) return false;
	for (const [i, b] of bookings.entries()) {
		const heard = hearParty({ raw: parts[i], plain: parts[i] });
		if (heard.kind !== "value" || heard.value.kind !== "total") return false;
		if (heard.value.partySize !== b.partySize || (heard.value.childCount ?? 0) !== b.childCount) return false;
	}
	if (kind === "cancel") return true;
	return digitRuns(text.plain, 4).some((run) => run.digits.endsWith(lastFour(snapshot.guestPhoneE164)));
}

/** 復唱より後の客の発言を全部見る。途中の «違います» を、最後の «はい» で消さない */
function judgeAnswers(
	readback: Readback,
	input: GateInput,
): { ok: true; seq: number } | { ok: false; reason: "no_answer" | "not_yes" | "said_no" | "answer_changes" } {
	const answers = input.turns.filter((turn) => turn.speaker === "caller" && turn.seq > readback.spokenSeq!);
	const judged = answers.map((turn) => ({
		seq: turn.seq,
		answer: judgeAnswer(turn.text, { snapshot: readback.snapshot, store: input.store, nowMs: input.nowMs }),
	}));
	const last = judged[judged.length - 1];
	if (!last) return { ok: false, reason: "no_answer" };
	if (judged.some((j) => j.answer === "change")) return { ok: false, reason: "answer_changes" };
	if (judged.some((j) => j.answer === "no")) return { ok: false, reason: "said_no" };
	if (last.answer !== "yes") return { ok: false, reason: "not_yes" };
	return { ok: true, seq: last.seq };
}

export function checkConfirmGate(input: GateInput): GateResult {
	const { kind, store, nowMs, hold, current } = input;
	const latest = input.readbacks[input.readbacks.length - 1] ?? null;
	const reasons: GateReason[] = [];
	const fail = (reason: GateReason) => reasons.push(reason);

	if (input.isEnded) fail("call_ended");
	if (input.isUncertain) fail("previous_uncertain");
	if ((kind === "change" && !store.allowChange) || (kind === "cancel" && !store.allowCancel)) fail("not_allowed");
	if (kind !== "create" && !input.isIdentified) fail("identity_not_verified");
	if (kind === "create" && input.duplicate === "unresolved") fail("duplicate_unresolved");

	let acceptedSeq = -1;
	if (!latest) fail("no_readback");
	else if (
		latest.id !== input.readbackId ||
		latest.kind !== kind ||
		latest.status === "stale" ||
		latest.status === "accepted"
	) {
		fail("stale_readback");
	} else {
		if (current === null || !isSameBooking(current, latest.snapshot)) fail("draft_changed");
		if (kind !== "cancel") {
			if (latest.snapshot.partySize > store.maxParty) fail("party_too_large");
			if (!hold) fail("hold_missing");
			else if (hold.expiresMs <= nowMs) fail("hold_expired");
			else if (!isSameSlot(hold.slot, latest.snapshot)) fail("hold_mismatch");
		}
		if (latest.status === "mismatch") fail("misread");
		else if (latest.spokenSeq === null) fail("not_spoken");
		else {
			// 話した文は、発言の記録からもう一度確かめる（状態の印だけを信じない）
			const turn = input.turns.find((t) => t.seq === latest.spokenSeq && t.speaker === "ai");
			if (!turn || turn.isInterrupted) fail("not_spoken");
			else if (!isSpokenCorrectly(turn.text, { ...latest, store, nowMs })) fail("misread");
			const { spokenSeq } = latest;
			const later = input.turns.filter((t) => t.speaker === "ai" && t.seq > spokenSeq);
			if (later.some((t) => contradicts(t.text, { ...latest, store, nowMs }))) fail("contradicted");
			const judged = judgeAnswers(latest, input);
			if (judged.ok) acceptedSeq = judged.seq;
			else fail(judged.reason);
		}
	}
	if (reasons.length > 0 || !latest) return { ok: false, reasons, readback: latest };
	return { ok: true, readback: latest, acceptedSeq };
}
