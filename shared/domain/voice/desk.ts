/**
 * #2194 電話の受付が台帳に対してすること（仮押さえ・復唱・確定・本人確認・伝言）。
 *
 * 【設計】
 * - 規則の会話（dialogue.ts）と音声モデルの道具（tools.ts）は、どちらもここを呼ぶ。台帳へ書く道は
 *   commitReadback の 1 本だけで、その入口に関所（gate.ts）がある。
 * - ここの関数は渡された session を書き換える。外から呼ぶ converse / runVoiceTool が先に写しを作るので、
 *   呼ぶ側から見れば «入れた状態は変わらない»。
 * - 台帳の返事が来なかった（例外）ときは «分からない» として扱う。書けたかどうか分からないまま
 *   «お取りしました» とも «取れませんでした» とも言わない。
 */
import { periodsFor, type ServicePeriod } from "../availability";
import { japaneseHolidayName } from "../holidays";
import { addDays } from "../serviceDate";
import { cutText } from "../storableText";
import { formatClock } from "../storeHours";
import { checkConfirmGate, isSameSlot, isSpokenCorrectly, type GateReason } from "./gate";
import {
	findSameVisit,
	identityGaps,
	isOwnBooking,
	MAX_IDENTITY_FAILURES,
	NO_EVIDENCE,
	voiceIdempotencyKey,
} from "./identity";
import { JA, readbackWords } from "./say.ja";
import type {
	BookingSnapshot,
	LedgerBooking,
	MessageKind,
	Readback,
	ReadbackKind,
	SlotRefusal,
	Spoken,
	VoiceDraft,
	VoiceEnv,
	VoiceOutcome,
	VoicePurpose,
	VoiceSession,
	VoiceSlot,
	VoiceStore,
	WriteAnswer,
	WriteRefusal,
} from "./types";

export const EMPTY_DRAFT: VoiceDraft = {
	serviceDate: null,
	timeWords: null,
	minute: null,
	partySize: null,
	partyDelta: null,
	minuteShift: null,
	childCount: null,
	seatTypeId: null,
	courseId: null,
	guestName: null,
	guestPhoneE164: null,
	isPhoneChecked: false,
	allergies: [],
	requests: [],
	asked: [],
};

export function createVoiceSession(input: {
	callId: string;
	callerPhoneE164: string | null;
	nowMs: number;
}): VoiceSession {
	return {
		version: 1,
		callId: input.callId,
		callerPhoneE164: input.callerPhoneE164,
		startedMs: input.nowMs,
		purpose: null,
		draft: { ...EMPTY_DRAFT },
		hold: null,
		readbacks: [],
		target: null,
		evidence: NO_EVIDENCE,
		identityFailures: 0,
		messageCount: 0,
		lastMessage: null,
		duplicate: "none",
		turns: [],
		written: [],
		isUncertain: false,
		outcome: null,
		isEnded: false,
		dialogue: {
			asking: { what: "purpose" },
			pending: [],
			restated: [],
			misses: 0,
			identityAsks: 0,
			silences: 0,
			nameMisses: 0,
			cutReadbacks: 0,
			hasWarned: false,
			hasGivenUp: false,
			dateScopes: [],
		},
	};
}

/** 途中の状態は JSON にできる値だけなので、写しは JSON で作れる */
export const copySession = (session: VoiceSession): VoiceSession => JSON.parse(JSON.stringify(session)) as VoiceSession;

/** その日に電話で受ける営業の枠 */
export function openPeriods(store: VoiceStore, serviceDate: string): ServicePeriod[] {
	return periodsFor(store.periods, serviceDate, store.overrides[serviceDate] ?? [], {
		isHoliday: japaneseHolidayName(serviceDate) !== null,
		rule: store.holidayRule,
	}).filter((period) => period.isWebOpen);
}

/** 休みの日の前後で、開いている日 */
export function openDaysNear(store: VoiceStore, serviceDate: string, today: string): string[] {
	const find = (step: number) => {
		for (let i = 1; i <= 7; i++) {
			const date = addDays(serviceDate, i * step);
			if (date >= today && openPeriods(store, date).length > 0) return date;
		}
		return null;
	};
	return [find(-1), find(1)].filter((date): date is string => date !== null);
}

// ---- 下書きと予約の中身 --------------------------------------------------------

export function slotOf(draft: VoiceDraft): VoiceSlot | null {
	if (draft.serviceDate === null || draft.minute === null || draft.partySize === null) return null;
	return {
		serviceDate: draft.serviceDate,
		minute: draft.minute,
		partySize: draft.partySize,
		childCount: draft.childCount ?? 0,
		seatTypeId: draft.seatTypeId,
		courseId: draft.courseId,
	};
}

export function bookingOf(b: LedgerBooking): BookingSnapshot {
	return {
		serviceDate: b.serviceDate,
		minute: b.minute,
		partySize: b.partySize,
		childCount: b.childCount,
		seatTypeId: b.seatTypeId,
		courseId: b.courseId,
		guestName: b.guestName,
		guestPhoneE164: b.guestPhoneE164,
		allergies: b.allergies,
		request: b.request,
	};
}

/** いまの下書きから、復唱して確定する中身を作る。足りなければ null */
export function snapshotOf(s: VoiceSession, kind: ReadbackKind): BookingSnapshot | null {
	if (kind === "cancel") return s.target && bookingOf(s.target);
	if (kind === "change" && !s.target) return null;
	const slot = slotOf(s.draft);
	if (!slot || s.draft.guestPhoneE164 === null) return null;
	return {
		...slot,
		guestName: s.draft.guestName,
		guestPhoneE164: s.draft.guestPhoneE164,
		allergies: s.draft.allergies,
		request: s.draft.requests.length === 0 ? null : s.draft.requests.join("、"),
	};
}

/** 本人と確かめた予約に、言われた変更を重ねる */
export function overlayChanges(said: VoiceDraft, target: LedgerBooking): VoiceDraft {
	const partySize = said.partySize ?? target.partySize + (said.partyDelta ?? 0);
	return {
		...said,
		serviceDate: said.serviceDate ?? target.serviceDate,
		minute: said.timeWords !== null ? null : (said.minute ?? target.minute + (said.minuteShift ?? 0)),
		partySize,
		partyDelta: null,
		minuteShift: null,
		childCount: said.childCount ?? Math.min(target.childCount, Math.max(0, partySize - 1)),
		seatTypeId: said.asked.includes("seat") ? said.seatTypeId : target.seatTypeId,
		courseId: said.asked.includes("course") ? said.courseId : target.courseId,
		guestName: said.guestName ?? target.guestName,
		guestPhoneE164: said.guestPhoneE164 ?? target.guestPhoneE164,
		isPhoneChecked: said.guestPhoneE164 === null || said.isPhoneChecked,
		allergies: [...new Set([...target.allergies, ...said.allergies])],
		requests: [...(target.request === null ? [] : [target.request]), ...said.requests],
	};
}

export type BookingItem = "date" | "time" | "party" | "children" | "seat" | "course" | "name" | "phone" | "allergies";

/** 新しい予約で、まだ決まっていない項目。並びは聞く順 */
export function missingItems(d: VoiceDraft, store: VoiceStore): BookingItem[] {
	const isAsked = (item: string) => d.asked.includes(item);
	const items: [BookingItem, boolean][] = [
		["date", d.serviceDate === null],
		["time", d.minute === null],
		["party", d.partySize === null],
		["children", store.ask.children !== "skip" && (d.partySize ?? 2) > 1 && d.childCount === null],
		["seat", store.ask.seat !== "skip" && !isAsked("seat") && store.seatTypes.length > 1],
		["course", store.ask.course !== "skip" && !isAsked("course") && store.courses.length > 0],
		["name", d.guestName === null && !isAsked("name")],
		["phone", d.guestPhoneE164 === null],
		["allergies", store.ask.allergies !== "skip" && !isAsked("allergies")],
	];
	return items.flatMap(([item, isMissing]) => (isMissing ? [item] : []));
}

/** 言われたとおりに控えたが、答えが «分からない» でも先へ進むために «聞いた» と記す */
export function markAsked(d: VoiceDraft, item: string): void {
	if (!d.asked.includes(item)) d.asked = [...d.asked, item];
}

// ---- 発言の記録 ----------------------------------------------------------------

export const latestReadback = (s: VoiceSession): Readback | null => s.readbacks[s.readbacks.length - 1] ?? null;

function updateReadback(s: VoiceSession, set: Partial<Readback>): void {
	const last = latestReadback(s);
	if (last) s.readbacks = [...s.readbacks.slice(0, -1), { ...last, ...set }];
}

export function pushTurn(s: VoiceSession, turn: { speaker: "caller" | "ai"; text: string; atMs: number }): number {
	const seq = s.turns.length + 1;
	s.turns = [...s.turns, { ...turn, seq, isInterrupted: false }];
	return seq;
}

/**
 * AI の発言が «どこまで届いたか» が分かったときに呼ぶ。復唱を最後まで、正しい数字で話し終えたときだけ
 * spoken になる。途中でさえぎられた復唱への «はい» は、何に «はい» と言ったのか分からない。
 */
export function settleAiTurn(s: VoiceSession, seq: number, isInterrupted: boolean, env: VoiceEnv): void {
	const turn = s.turns.find((t) => t.seq === seq);
	if (!turn) return;
	if (isInterrupted) s.turns = s.turns.map((t) => (t.seq === seq ? { ...t, isInterrupted: true } : t));
	const readback = latestReadback(s);
	if (!readback || !["prepared", "interrupted", "mismatch"].includes(readback.status)) return;
	// «少々お待ちください» のような、復唱ではない発言は数えない
	if (!/[0-9０-９一二三四五六七八九十]/.test(turn.text)) return;
	if (isInterrupted) return updateReadback(s, { status: "interrupted" });
	const isRight = isSpokenCorrectly(turn.text, { ...readback, store: env.store, nowMs: env.nowMs });
	if (isRight) updateReadback(s, { status: "spoken", spokenSeq: seq });
	else updateReadback(s, { status: "mismatch", misreadCount: readback.misreadCount + 1 });
}

// ---- 仮押さえ ------------------------------------------------------------------

/** 残りがこれを切ったら延ばす */
const EXTEND_WHEN_LEFT_MS = 2 * 60_000;

/** 同じ番号・同じ日の、もう入っている予約。台帳に届かなければ "down" */
export async function findDuplicate(s: VoiceSession, env: VoiceEnv): Promise<LedgerBooking | null | "down"> {
	const { serviceDate, minute } = s.draft;
	const guestPhoneE164 = s.draft.guestPhoneE164 ?? s.callerPhoneE164;
	if (serviceDate === null || minute === null || guestPhoneE164 === null) return null;
	try {
		const bookings = await env.ledger.findBookings({ phoneE164: guestPhoneE164, code: null });
		return findSameVisit(bookings, { storeId: env.store.id, guestPhoneE164, serviceDate, minute })?.booking ?? null;
	} catch {
		return "down";
	}
}

export type HoldResult =
	| { status: "ok" }
	| { status: "refused"; refusal: SlotRefusal; wasLost: boolean }
	/** 台帳に届かない */
	| { status: "down" };

/** 下書きの枠を仮押さえする。もう押さえていれば、期限だけ確かめる */
export async function ensureHold(s: VoiceSession, env: VoiceEnv): Promise<HoldResult> {
	const slot = slotOf(s.draft);
	if (!slot) throw new Error("SLOT_INCOMPLETE");
	const current = s.hold !== null && isSameSlot(s.hold.slot, slot) ? s.hold : null;
	try {
		if (current && current.expiresMs - env.nowMs > EXTEND_WHEN_LEFT_MS) return { status: "ok" };
		if (current && current.expiresMs > env.nowMs) {
			const extended = await env.ledger.extendHold(current.id);
			if (extended && extended.expiresMs > env.nowMs) {
				s.hold = { ...current, expiresMs: extended.expiresMs };
				return { status: "ok" };
			}
		}
		const answer = await env.ledger.holdSlot({
			callId: s.callId,
			slot,
			replacesHoldId: s.hold?.id ?? null,
			changingReservationId: s.purpose === "change" ? (s.target?.id ?? null) : null,
		});
		if (answer.status === "held") {
			s.hold = { id: answer.holdId, slot, expiresMs: answer.expiresMs };
			return { status: "ok" };
		}
		if (current) s.hold = null;
		return { status: "refused", refusal: answer, wasLost: current !== null };
	} catch {
		return { status: "down" };
	}
}

export async function dropHold(s: VoiceSession, env: VoiceEnv): Promise<void> {
	if (!s.hold) return;
	const { id } = s.hold;
	s.hold = null;
	// 手放せなくても期限で消える
	await env.ledger.releaseHold(id).catch(() => undefined);
}

// ---- 復唱と確定 ----------------------------------------------------------------

/** いまの中身で復唱を作る。前の復唱は無効になる */
export function prepareReadback(
	s: VoiceSession,
	env: VoiceEnv,
	kind: ReadbackKind,
): { readback: Readback; words: Spoken } | null {
	const snapshot = snapshotOf(s, kind);
	if (!snapshot) return null;
	const before = kind === "change" && s.target ? bookingOf(s.target) : null;
	// 変更で番号も変えたときも、聞き違いのまま «ご連絡先» を書き換えない
	const readsAllDigits = kind !== "cancel" && !s.draft.isPhoneChecked;
	const words = readbackWords({ kind, snapshot, before, store: env.store, readsAllDigits });
	const last = latestReadback(s);
	const isRepeat = last !== null && last.kind === kind && JSON.stringify(last.snapshot) === JSON.stringify(snapshot);
	if (last && last.status !== "accepted")
		updateReadback(s, { status: last.status === "spoken" ? "rejected" : "stale" });
	const readback: Readback = {
		id: env.newId(),
		kind,
		snapshot,
		before,
		text: words.text,
		speech: words.speech,
		readsAllDigits,
		status: "prepared",
		spokenSeq: null,
		misreadCount: isRepeat ? last.misreadCount : 0,
		acceptedSeq: null,
	};
	s.readbacks = [...s.readbacks, readback];
	return { readback, words };
}

export type CommitResult =
	| { status: "written"; answer: Extract<WriteAnswer, { status: "confirmed" | "requested" }>; booking: BookingSnapshot }
	/** 予約を作らない設定（test） */
	| { status: "dry_run"; booking: BookingSnapshot }
	| { status: "gate"; reasons: readonly GateReason[] }
	| { status: "refused"; reason: WriteRefusal }
	/** 書けたか分からない。isNoted は、店への伝言を残せたか */
	| { status: "unknown"; isNoted: boolean };

/**
 * 復唱への «はい» を受けて台帳へ書く。**書き込みはこの関数だけ**。
 */
export async function commitReadback(
	s: VoiceSession,
	env: VoiceEnv,
	kind: ReadbackKind,
	readbackId: string,
): Promise<CommitResult> {
	const gate = checkConfirmGate({
		kind,
		readbackId,
		store: env.store,
		nowMs: env.nowMs,
		current: snapshotOf(s, kind),
		readbacks: s.readbacks,
		hold: s.hold,
		turns: s.turns,
		isIdentified: s.target !== null,
		duplicate: s.duplicate,
		isUncertain: s.isUncertain,
		isEnded: s.isEnded,
	});
	if (!gate.ok) return { status: "gate", reasons: gate.reasons };
	const booking = gate.readback.snapshot;
	updateReadback(s, { status: "accepted", acceptedSeq: gate.acceptedSeq });
	if (env.store.confirmMode === "test") {
		await dropHold(s, env);
		return { status: "dry_run", booking };
	}

	const idempotencyKey = voiceIdempotencyKey(s.callId, readbackId);
	const mode = env.store.confirmMode;
	const { target, hold } = s;
	const write = (): Promise<WriteAnswer> => {
		if (kind === "create") {
			return env.ledger.confirmBooking({ callId: s.callId, idempotencyKey, holdId: hold!.id, booking, mode });
		}
		const base = { callId: s.callId, idempotencyKey, reservationId: target!.id, lockNo: target!.lockNo };
		return kind === "change"
			? env.ledger.changeBooking({ ...base, holdId: hold!.id, booking, mode })
			: env.ledger.cancelBooking(base);
	};
	const answer = await writeOnce(write, () => env.ledger.findByIdempotencyKey(idempotencyKey));

	if (answer === null) {
		s.isUncertain = true;
		// «対応できるかを店の者からご連絡します» は、書けたと分かったときの伝言でしか届かない
		const allergies = booking.allergies.length === 0 ? "" : `、アレルギー「${booking.allergies.join("、")}」`;
		s.outcome = "error";
		const isNoted = await leaveMessage(s, env, {
			kind: "unconfirmed",
			body: `${KIND_NAMES[kind]}の結果を確かめられていません。台帳を見て、お客様へご連絡ください。${describe(booking)}${allergies}`,
			isUrgent: true,
		});
		return { status: "unknown", isNoted };
	}
	if (answer.status === "refused") {
		if (answer.reason === "hold_expired" || answer.reason === "full") s.hold = null;
		return { status: "refused", reason: answer.reason };
	}
	s.hold = null;
	s.written = [
		...s.written,
		{ kind, reservationId: answer.reservationId, code: answer.code, isRequest: answer.status === "requested" },
	];
	s.outcome =
		answer.status === "requested"
			? "requested"
			: ({ create: "booked", change: "changed", cancel: "cancelled" } as const)[kind];
	// 直後に «やっぱり 8 時に» と言われたとき、本人確認をやり直さずに変えられるようにする。
	// 店の承認を待つ変更では、台帳の予約はまだ元のまま
	if (kind === "cancel") s.target = null;
	else if (kind === "create" || answer.status === "confirmed") {
		s.target = { ...booking, id: answer.reservationId, code: answer.code, lockNo: answer.lockNo };
	}
	const known = gate.readback.before?.allergies ?? [];
	const added = kind === "cancel" ? [] : booking.allergies.filter((item) => !known.includes(item));
	if (added.length > 0) {
		// «対応できるかを店の者からご連絡します» と言ってあるので、連絡する仕事を店に渡す
		await leaveMessage(s, env, {
			kind: "allergy",
			body: `アレルギー「${added.join("、")}」に対応できるか、お客様へご連絡ください。${describe(booking)}`,
			isUrgent: false,
			reservationId: answer.reservationId,
		});
	}
	return { status: "written", answer, booking };
}

const KIND_NAMES: Readonly<Record<ReadbackKind, string>> = {
	create: "新しいご予約",
	change: "ご予約の変更",
	cancel: "ご予約の取消",
};

/** 時間切れなら同じ冪等キーで 1 回だけ送り直し、それでも分からなければ冪等キーで探す。最後まで分からなければ null */
async function writeOnce(
	write: () => Promise<WriteAnswer>,
	find: () => Promise<WriteAnswer | null>,
): Promise<WriteAnswer | null> {
	for (let attempt = 0; attempt < 2; attempt++) {
		try {
			return await write();
		} catch {
			// 次の試みへ
		}
	}
	return find().catch(() => null);
}

// ---- 本人確認 ------------------------------------------------------------------

export type IdentifyResult = "found" | "need_evidence" | "many" | "failed" | "locked" | "down";

/** 本人と確かめるために、次に聞くこと */
export const identityQuestion = (s: VoiceSession): Spoken =>
	JA.askIdentity(identityGaps(s.evidence, s.callerPhoneE164));

/** 変更・取消の相手を、客の言ったことから 1 つに決める */
export async function identifyBooking(s: VoiceSession, env: VoiceEnv): Promise<IdentifyResult> {
	if (s.target) return "found";
	if (s.identityFailures >= MAX_IDENTITY_FAILURES) return "locked";
	const { evidence, callerPhoneE164 } = s;
	if (identityGaps(evidence, callerPhoneE164).length > 0) return "need_evidence";
	const phones = [...new Set([callerPhoneE164, evidence.phoneE164])].filter((p): p is string => p !== null);
	let rows: LedgerBooking[];
	try {
		const answers = await Promise.all(
			(phones.length > 0 ? phones : [null]).map((phoneE164) =>
				env.ledger.findBookings({ phoneE164, code: evidence.code }),
			),
		);
		rows = answers.flat();
	} catch {
		return "down";
	}
	const own = rows.filter(
		(row, i) => rows.findIndex((other) => other.id === row.id) === i && isOwnBooking(row, evidence, callerPhoneE164),
	);
	if (own.length > 1) return "many";
	if (own.length === 1) {
		s.target = own[0];
		return "found";
	}
	s.identityFailures += 1;
	// 最後に名乗った名前と番号は、店が折り返せるよう伝言に残す
	if (s.identityFailures >= MAX_IDENTITY_FAILURES) return "locked";
	// 聞き違いを引きずらない。次は初めから言ってもらう
	s.evidence = NO_EVIDENCE;
	return "failed";
}

// ---- 店への伝言 ----------------------------------------------------------------

/** 店の人が目で読む日時。読み上げの «夕方の5時» ではなく、台帳と同じ «12月28日（月）17:00» */
function whenLabel(serviceDate: string, minute: number | null): string {
	const [, month, day] = serviceDate.split("-").map(Number);
	const weekday = "日月火水木金土"[new Date(`${serviceDate}T00:00:00Z`).getUTCDay()];
	return `${month}月${day}日（${weekday}）${minute === null ? "" : formatClock(minute)}`;
}
const partyLabel = (partySize: number, childCount: number | null) =>
	`${partySize}名${childCount ? `（うちお子様${childCount}名）` : ""}`;

function describe(b: BookingSnapshot): string {
	const name = b.guestName === null ? "" : ` / ${b.guestName}様`;
	return `${whenLabel(b.serviceDate, b.minute)} / ${partyLabel(b.partySize, b.childCount)}${name}`;
}

/** 店の人が聞き直さなくて済むよう、分かっていることを 1 行にする */
export function summarize(s: VoiceSession, store: VoiceStore): string {
	const d = s.draft;
	const parts = [
		d.serviceDate === null ? null : whenLabel(d.serviceDate, slotOf(d)?.minute ?? null),
		d.partySize === null ? null : partyLabel(d.partySize, d.childCount),
		store.seatTypes.find((seat) => seat.id === d.seatTypeId)?.name ?? null,
		store.courses.find((course) => course.id === d.courseId)?.name ?? null,
		d.guestName === null ? null : `${d.guestName}様`,
		d.allergies.length === 0 ? null : `アレルギー: ${d.allergies.join("、")}`,
		d.requests.length === 0 ? null : `ご希望: ${d.requests.join("、")}`,
	];
	return parts.filter((part): part is string => part !== null).join(" / ");
}

export const phoneOf = (s: VoiceSession): string | null =>
	s.draft.guestPhoneE164 ?? s.callerPhoneE164 ?? s.evidence.phoneE164 ?? s.target?.guestPhoneE164 ?? null;

/** 伝言を店の受付箱へ。届かなければ 1 回だけ送り直す。届いたかを返す */
export async function leaveMessage(
	s: VoiceSession,
	env: VoiceEnv,
	message: { kind: MessageKind; body: string; isUrgent: boolean; reservationId?: string | null },
): Promise<boolean> {
	const content = {
		kind: message.kind,
		body: cutText(message.body, 1000),
		isUrgent: message.isUrgent,
		phoneE164: phoneOf(s),
		guestName: s.draft.guestName ?? s.target?.guestName ?? s.evidence.guestName,
		reservationId: message.reservationId ?? s.target?.id ?? null,
	};
	const key = JSON.stringify(content);
	if (s.lastMessage === key) return true;
	s.messageCount += 1;
	const idempotencyKey = `voice:${s.callId}:message:${s.messageCount}`;
	const send = () => env.ledger.takeMessage({ callId: s.callId, idempotencyKey, ...content });
	try {
		await send().catch(send);
		s.lastMessage = key;
		return true;
	} catch {
		return false;
	}
}

/** 店が登録していないことを聞かれた。«店の者からお答えします» と言えるのは、これが true のときだけ */
export async function leaveQuestion(s: VoiceSession, env: VoiceEnv, question: string): Promise<boolean> {
	if (phoneOf(s) === null) return false;
	return leaveMessage(s, env, { kind: "other", body: `ご質問: ${question}`, isUrgent: false });
}

/** 通話を終える。決まらないまま切れた用件は、番号と一緒に店の受付箱へ残す */
export async function endCall(s: VoiceSession, env: VoiceEnv, outcome: VoiceOutcome | null): Promise<void> {
	if (s.isEnded) return;
	if (outcome) s.outcome = outcome;
	const purpose = s.purpose === null ? undefined : OPEN_PURPOSES[s.purpose];
	if (outcome === null && purpose !== undefined) {
		// 前に質問に答えていても、この通話の終わり方は «途中で切れた»
		if (s.outcome === "info") s.outcome = null;
		await leaveMessage(s, env, {
			kind: "dropped",
			body: `${purpose}の途中で通話が切れました。${summarize(s, env.store)}`,
			isUrgent: false,
		});
	}
	await dropHold(s, env);
	s.outcome ??= "abandoned";
	s.isEnded = true;
}

const OPEN_PURPOSES: Partial<Record<VoicePurpose, string>> = {
	create: "新しいご予約",
	change: "変更",
	cancel: "取消",
	waitlist: "キャンセル待ち",
};
