/**
 * #2194 確定の関所。
 *
 * 【設計】
 * - 電話で受けた予約の作成・変更・取消は、**必ずこの関数が通したものだけ** を台帳へ書く。
 *   規則の会話も音声モデルも、ここを通らずに確定する道を持たない。モデルに任せるのは
 *   聞き取りと言い回しだけで、«確定してよいか» は任せない。
 * - 条件は 1 つでも欠ければ拒む。欠けたものは全部返す（何が足りなかったかを通話の記録に残すため）。
 * - 復唱の文はサーバーが作るが、音声モデルは言い換えることがある。だから «読ませた文» ではなく
 *   **実際に話した文字起こし** に、日付・時刻・人数・番号と、席・コース・名前・アレルギーが正しく
 *   入っているかを確かめる。読み飛ばしたものに «はい» は付かない。
 * - 要望（«窓側»）だけは照合しない。約束しない控えなので、言い回しが違っても予約の中身は変わらない。
 * - 店が書いた字（取消の決まり・席とコースの名前）にも «3 日前»«2 名掛け» のような数字が入る。
 *   予約の数字と取り違えないよう、比べる前に外す。
 */
import { addDays } from "../serviceDate";
import { hear, type HearContext } from "./hear";
import { dateMentions, isInScopes, voiceClock } from "./hearDate";
import { lastFour, nameSpan, spokenDigits } from "./hearContact";
import { hearParty } from "./hearParty";
import { hearReply, isMurmur } from "./hearPurpose";
import { minutesOf, timeMentions } from "./hearTime";
import { ANY, NO_COURSE, nameMentions } from "./hearWishes";
import { NOTES } from "./say.ja";
import { isSameSurname } from "./surnames";
import { blank, digitRuns, foldName, readSpeech, toHiragana, type Span, type SpeechText } from "./text";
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
	/** 返事が «はい» かどうか分からない（相づちだけ） */
	"not_yes",
	/** 復唱の後に何か言ったが、読み取れなかった。直したかったのかもしれない */
	"answer_unknown",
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
 * 1 つでも違えば change（«はい、あ、やっぱり 8 時»）。«7 時以降»«7 時より後» のように幅を持たせた
 * 言い方は、復唱した時刻と同じことを言っていないので «はい» にしない。
 *
 * unclear は相づち（«うーん»）、unknown は **何か言ったのに読み取れない** もの（«ホヤもだめで…»）。
 * 直したかったのかもしれないので、後の «はい» で上書きさせず、復唱からやり直す。
 */
export function judgeAnswer(
	answer: string,
	about: { snapshot: BookingSnapshot; store: VoiceStore; nowMs: number },
): "yes" | "no" | "change" | "unclear" | "unknown" {
	const { snapshot, store, nowMs } = about;
	const text = readSpeech(answer);
	const ctx: HearContext = {
		store,
		nowMs,
		asking: "readback",
		near: snapshot.serviceDate,
		allergies: snapshot.allergies,
		isAllergyOpen: snapshot.request?.includes(NOTES.allergyUnsure) ?? false,
	};
	const h = hear(text, ctx);
	const spans: Span[] = [];
	const isSameDate = (): boolean => {
		if (h.date.kind === "value") return h.date.value === snapshot.serviceDate;
		if (h.date.kind !== "ambiguous") return false;
		// «はい、来週で»«はい、金曜で»。復唱した日がその中にあるなら、同じことを言っている
		if (h.date.why === "too_wide") return isInScopes(snapshot.serviceDate, h.date.scopes ?? []);
		return h.date.why === "which_week" && h.date.options.includes(snapshot.serviceDate);
	};
	const isSameParty = (): boolean => {
		if (h.party.kind !== "value") return false;
		const said = h.party.value;
		if (said.kind === "delta") return false;
		if (said.kind === "children") return said.childCount === snapshot.childCount;
		return (
			said.partySize === snapshot.partySize && (said.childCount === null || said.childCount === snapshot.childCount)
		);
	};
	const isSameTime = (): boolean =>
		h.time.kind === "value" && h.time.value.about === "exact" && minutesOf(h.time.value).includes(snapshot.minute);
	const isSamePhone = (): boolean => h.phone.kind === "value" && h.phone.value === snapshot.guestPhoneE164;
	const isSameSeat = (): boolean =>
		h.seat.kind === "value" && (h.seat.value === ANY ? null : h.seat.value) === snapshot.seatTypeId;
	const isSameCourse = (): boolean =>
		h.course.kind === "value" && (h.course.value === NO_COURSE ? null : h.course.value) === snapshot.courseId;
	const said = [
		[h.date, isSameDate],
		[h.time, isSameTime],
		[h.party, isSameParty],
		[h.phone, isSamePhone],
		[h.seat, isSameSeat],
		[h.course, isSameCourse],
	] as const;
	for (const [heard, isSame] of said) {
		if (heard.kind === "none") continue;
		if (!isSame()) return "change";
		spans.push(...heard.spans);
	}
	if (h.timeShift !== null || h.wish !== null) return "change";
	const { allergies } = h;
	if (allergies && (allergies.isSevere || allergies.isUnsure || allergies.items.length > 0 || allergies.cleared))
		return "change";
	if (h.purpose === "cancel" || h.purpose === "human") return "change";
	const { guestName } = snapshot;
	if (h.name !== null && (guestName === null || !isSameSurname(h.name.name, guestName))) return "change";
	const named = guestName === null ? null : nameSpan(text.plain, guestName);
	if (named) spans.push(named);
	// «9 日の夜で» の «夜» も、復唱と同じことを言っている
	const isNight = snapshot.minute >= 17 * 60;
	const words = blank(text.plain, spans)
		.replace(isNight ? /、の?(?:夜|よる|晩|ばん)/g : /、の?お?(?:昼|ひる)/g, "、")
		.replace(/、(?:の|に|で|です|と|から)+(?=、|お願い|大丈夫|$)/g, "、");
	const reply = hearReply(words);
	if (reply === "yes" || reply === "no" || reply === "change") return reply;
	return isMurmur(words) ? "unclear" : "unknown";
}

type ReadbackFacts = {
	snapshot: BookingSnapshot;
	before: BookingSnapshot | null;
	store: VoiceStore;
	nowMs: number;
	kind: ReadbackKind;
	readsAllDigits: boolean;
};

const bookingsOf = ({ snapshot, before }: ReadbackFacts): BookingSnapshot[] => [...(before ? [before] : []), snapshot];

/**
 * 話した文から、予約の数字と紛らわしい字を外す。
 * words は名前・要望・店の決まり（«20 時までに»«3 日前まで»）を外したもの、
 * numbers はさらに席とコースの名前（«2 名掛け»）も塗りつぶしたもの
 */
function readSpoken(spoken: string, about: ReadbackFacts): { words: SpeechText; numbers: SpeechText } {
	const { store } = about;
	const names = [...store.seatTypes, ...store.courses].flatMap((item) => [item.name, ...item.aliases]).map(foldName);
	const quoted = bookingsOf(about).flatMap((b) => [b.request, b.guestName, ...b.allergies]);
	const whole = [store.cancelPolicy, ...quoted]
		.flatMap((words) => (words ? [words.normalize("NFKC")] : []))
		// 要望が «個室» だけのとき、席の «個室» まで外さない
		.filter((words) => !names.some((name) => name.includes(foldName(words))))
		.sort((a, b) => b.length - a.length)
		.reduce((rest, words) => rest.split(words).join(""), spoken.normalize("NFKC"));
	const words = readSpeech(whole);
	return { words, numbers: { raw: words.raw, plain: blank(words.plain, nameMentions(words.plain, store)) } };
}

/** 話した文に出てくる席とコースの ID。登録名でも別名でもよい */
const choicesIn = (plain: string, store: VoiceStore): string[] => nameMentions(plain, store).map((m) => m.value);
const choicesOf = (b: BookingSnapshot): string[] =>
	[b.seatTypeId, b.courseId].filter((id): id is string => id !== null);

/** «◯◯のご予約を、◯◯に変更します» の前と後ろ */
function splitChange(plain: string): [string, string] {
	const at = plain.indexOf("予約を");
	return at < 0 ? [plain, ""] : [plain.slice(0, at), plain.slice(at)];
}

/** 復唱の後の AI の発言に、復唱と違う日付・時刻・人数・席・コースが混じっているか */
export function contradicts(spoken: string, about: ReadbackFacts): boolean {
	if (isSpokenCorrectly(spoken, about)) return false;
	const { snapshot, store, nowMs } = about;
	const { words, numbers: text } = readSpoken(spoken, about);
	const dates = dateMentions(text, voiceClock(nowMs, store));
	if (dates.some((d) => !d.dates.includes(snapshot.serviceDate))) return true;
	if (timeMentions(text).some((m) => !minutesOf(m.value).includes(snapshot.minute))) return true;
	if (choicesIn(words.plain, store).some((id) => !choicesOf(snapshot).includes(id))) return true;
	const party = hearParty(text);
	return (
		party.kind !== "none" &&
		(party.kind !== "value" || party.value.kind !== "total" || party.value.partySize !== snapshot.partySize)
	);
}

/** «佐藤様» と話したか。別の人の名前を «様» で呼んでいたら、名前が合っていても通さない */
function isNameSpoken(spoken: string, guestName: string): boolean {
	const text = spoken.normalize("NFKC").replace(/\s/g, "");
	const called = [...text.matchAll(/様|さま/g)]
		.map((m) => text.slice(Math.max(0, m.index! - 16), m.index!))
		.filter((before) => !/(?:名|人|めい|お子|お客|皆|みな)$/.test(before));
	if (called.length === 0) return nameSpan(text, guestName) !== null;
	const written = toHiragana(guestName.normalize("NFKC").replace(/\s/g, ""));
	return called.every(
		(before) =>
			toHiragana(before).endsWith(written) ||
			Array.from({ length: before.length }, (_, i) => before.slice(i)).some((tail) => isSameSurname(tail, guestName)),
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
	const { words, numbers: text } = readSpoken(spoken, about);
	const clock = voiceClock(nowMs, store);
	const bookings = bookingsOf(about);

	// 日付が変わった後の枠は、営業日と暦の日の両方を言う
	const datesOf = (b: BookingSnapshot) =>
		b.minute < 1440 ? [b.serviceDate] : [b.serviceDate, addDays(b.serviceDate, 1)];
	// 変更は «前を後に» の順で言う。前と後ろのそれぞれに、反対側の中身が混じっていてはならない
	const [head, tail] = before ? splitChange(text.plain) : [text.plain, ""];
	const [headWords, tailWords] = before ? splitChange(words.plain) : [words.plain, ""];
	const parts = [
		{ plain: head, words: headWords },
		{ plain: tail, words: tailWords },
	];
	const dates: string[] = [];
	const times: (readonly number[])[] = [];
	for (const [i, b] of bookings.entries()) {
		const part: SpeechText = { raw: parts[i].plain, plain: parts[i].plain };
		const partDates = dateMentions(part, clock);
		if (!partDates.every((d) => d.dates.length === 1 && datesOf(b).includes(d.dates[0]))) return false;
		dates.push(...partDates.map((d) => d.dates[0]));
		const partTimes = timeMentions(part).map((m) => minutesOf(m.value));
		if (!partTimes.every((minutes) => minutes.includes(b.minute))) return false;
		times.push(...partTimes);

		const heard = hearParty(part);
		if (heard.kind !== "value" || heard.value.kind !== "total") return false;
		if (heard.value.partySize !== b.partySize || (heard.value.childCount ?? 0) !== b.childCount) return false;
		// 席とコースも過不足なく言う（«カウンター» を «個室» と言い換えない）
		const choices = choicesIn(parts[i].words, store);
		if (!choicesOf(b).every((id) => choices.includes(id)) || !choices.every((id) => choicesOf(b).includes(id)))
			return false;
	}
	if (!bookings.every((b) => dates.includes(b.serviceDate))) return false;
	if (!bookings.every((b) => times.some((minutes) => minutes.includes(b.minute)))) return false;
	if (kind === "cancel") return true;

	const kana = toHiragana(spoken.normalize("NFKC"));
	const allergies = [...new Set(bookings.flatMap((b) => b.allergies))];
	// 控えから外すものも、黙って外さない
	if (!allergies.every((item) => kana.includes(toHiragana(item.normalize("NFKC"))))) return false;
	if (snapshot.guestName !== null && !isNameSpoken(spoken, snapshot.guestName)) return false;

	// 番号は、話した桁の全部が合っていること。確かめていない番号は、下 4 桁だけでは通さない
	const digits = spokenDigits(snapshot.guestPhoneE164);
	const runs = digitRuns(text.plain, 4).map((run) => run.digits);
	const isWhole = (run: string) => run.endsWith(digits);
	if (runs.some((run) => run.length >= 9 && !isWhole(run))) return false;
	return about.readsAllDigits ? runs.some(isWhole) : runs.some((run) => run.endsWith(lastFour(digits)));
}

/** 復唱より後の客の発言を全部見る。途中の «違います» を、最後の «はい» で消さない */
function judgeAnswers(
	readback: Readback,
	input: GateInput,
):
	| { ok: true; seq: number }
	| { ok: false; reason: "no_answer" | "not_yes" | "said_no" | "answer_changes" | "answer_unknown" } {
	const answers = input.turns.filter((turn) => turn.speaker === "caller" && turn.seq > readback.spokenSeq!);
	const judged = answers.map((turn) => ({
		seq: turn.seq,
		answer: judgeAnswer(turn.text, { snapshot: readback.snapshot, store: input.store, nowMs: input.nowMs }),
	}));
	const last = judged[judged.length - 1];
	if (!last) return { ok: false, reason: "no_answer" };
	if (judged.some((j) => j.answer === "change")) return { ok: false, reason: "answer_changes" };
	if (judged.some((j) => j.answer === "no")) return { ok: false, reason: "said_no" };
	if (judged.some((j) => j.answer === "unknown")) return { ok: false, reason: "answer_unknown" };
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
