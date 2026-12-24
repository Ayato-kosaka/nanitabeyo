/**
 * #2194 音声モデルに渡す道具の、受け側。
 *
 * 【設計】
 * - モデルに任せるのは聞き取りと言い回しだけ。道具の引数は «モデルがこう聞いた» という申告として扱い、
 *   受けられる日時か・枠があるか・確定してよいかは、規則の会話と同じ desk.ts / gate.ts が決める。
 * - 店・通話・発信者の番号は引数に無い。モデルが選べるものにすると、言葉で別の店や別の客へ向けられる。
 * - 返事の say は、客にそのまま言える文。断る理由をモデルに作らせない。
 * - 復唱への «はい» は、モデルの判断ではなく **文字起こし** で見る。noteCallerTurn と noteAiTurn を
 *   発言ごとに必ず呼ぶこと。呼び忘れると確定は必ず断られる（黙って通ることはない）。
 */
import type { RejectReason } from "../availability";
import { addDays, formatMinute } from "../serviceDate";
import {
	commitReadback,
	copySession,
	EMPTY_DRAFT,
	endCall,
	ensureHold,
	findDuplicate,
	identifyBooking,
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
	type BookingItem,
} from "./desk";
import type { GateReason } from "./gate";
import { checkJapanesePhone, lastFour } from "./hearContact";
import { isCalendarDate, voiceClock } from "./hearDate";
import { hearDuplicateAnswer, hearPurpose, hearQuestion } from "./hearPurpose";
import { resolveTime } from "./hearTime";
import { hearAllergies } from "./hearWishes";
import { identityGaps } from "./identity";
import { hoursWords, isFullReason, itemQuestion, JA } from "./say.ja";
import { foldName, readSpeech, toKatakana } from "./text";
import type {
	MessageKind,
	ReadbackKind,
	SlotOffer,
	SlotRefusal,
	Spoken,
	VoiceDraft,
	VoiceEnv,
	VoiceSession,
	VoiceSlot,
	VoiceStore,
} from "./types";

// ---- 道具の一覧（モデルへ渡す定義と、引数の検査は同じ表から） ----------------------------

type Field =
	| { type: "string"; description: string; enum?: readonly string[]; maxLength?: number; pattern?: string }
	| { type: "integer"; description: string; minimum: number; maximum: number }
	| { type: "boolean"; description: string }
	| { type: "array"; description: string; items: { type: "string"; maxLength: number }; maxItems: number };
export type VoiceToolDefinition = {
	name: VoiceToolName;
	description: string;
	parameters: { type: "object"; properties: Record<string, Field>; required: string[]; additionalProperties: false };
};

export const VOICE_TOOL_NAMES = [
	"update_draft",
	"check_availability",
	"hold_slot",
	"prepare_readback",
	"confirm_booking",
	"find_reservations",
	"change_booking",
	"cancel_booking",
	"add_to_waitlist",
	"get_store_info",
	"take_message",
	"transfer_or_end",
] as const;
export type VoiceToolName = (typeof VOICE_TOOL_NAMES)[number];

const MESSAGE_KINDS = [
	"callback",
	"late",
	"lost_item",
	"sales",
	"large_party",
	"allergy",
	"other",
] as const satisfies readonly MessageKind[];
const ANY_SEAT = "any";
const NO_COURSE = "none";
/** 発信者の番号をそのまま使う。番号そのものはモデルに渡さない */
const CALLER_PHONE = "caller";

export function voiceToolDefinitions(store: VoiceStore): VoiceToolDefinition[] {
	const date: Field = { type: "string", description: "来店日。YYYY-MM-DD", pattern: "^\\d{4}-\\d{2}-\\d{2}$" };
	const time: Field = {
		type: "string",
		description: "来店時刻。24 時間の HH:MM。夜の 7 時は 19:00、日付が変わった後の 1 時は 25:00",
		pattern: "^\\d{1,2}:\\d{2}$",
	};
	const partySize: Field = { type: "integer", description: "子どもを含む全部の人数", minimum: 1, maximum: 99 };
	const seat: Field = {
		type: "string",
		description: `席の種類。${store.seatTypes.map((s) => `${s.id}=${s.name}`).join("、")}、${ANY_SEAT}=希望なし`,
		enum: [...store.seatTypes.map((s) => s.id), ANY_SEAT],
	};
	const course: Field = {
		type: "string",
		description: `コース。${store.courses.map((c) => `${c.id}=${c.name}`).join("、")}、${NO_COURSE}=お席だけ`,
		enum: [...store.courses.map((c) => c.id), NO_COURSE],
	};
	const name: Field = { type: "string", description: "お名前。カタカナの読み", maxLength: 40 };
	const phone: Field = {
		type: "string",
		description: `電話番号の全部の桁。おかけの番号でよいと言われたら ${CALLER_PHONE}`,
		maxLength: 20,
	};
	const readbackId: Field = { type: "string", description: "prepare_readback が返した readback_id", maxLength: 100 };
	const tool = (
		toolName: VoiceToolName,
		description: string,
		properties: Record<string, Field>,
		required: string[] = [],
	): VoiceToolDefinition => ({
		name: toolName,
		description,
		parameters: { type: "object", properties, required, additionalProperties: false },
	});
	return [
		tool("update_draft", "聞き取れた項目だけを控える。返事の say が次に言う文。推測した値は入れない", {
			date,
			time,
			party_size: partySize,
			child_count: { type: "integer", description: "うち子どもの人数。いなければ 0", minimum: 0, maximum: 98 },
			name,
			phone,
			seat_type: seat,
			course,
			allergies: {
				type: "array",
				description: "召し上がれないもの。無いと言われたら空",
				items: { type: "string", maxLength: 40 },
				maxItems: 10,
			},
			request: { type: "string", description: "席の種類やコースに無い希望。言われた言葉のまま", maxLength: 200 },
			intent: {
				type: "string",
				description: "取ったばかりの予約がある通話で、新しい予約か、その予約の変更か",
				enum: ["new", "change"],
			},
		}),
		tool(
			"check_availability",
			"空きを調べる。控えは変えない",
			{ date, time, party_size: partySize, seat_type: seat, course },
			["date", "time", "party_size"],
		),
		tool(
			"hold_slot",
			"日時と人数がそろったら、すぐ枠を仮に押さえる",
			{ date, time, party_size: partySize, seat_type: seat, course },
			["date", "time", "party_size"],
		),
		tool(
			"prepare_readback",
			"復唱の文を作る。返ってきた say を、一字も変えずに最後まで読む",
			{ kind: { type: "string", description: "新しい予約・変更・取消", enum: ["create", "change", "cancel"] } },
			["kind"],
		),
		tool("confirm_booking", "復唱に «はい» と言われた後にだけ、予約を確定する", { readback_id: readbackId }, [
			"readback_id",
		]),
		tool(
			"find_reservations",
			"変更・取消をする予約を探す。客が言ったことだけを入れる",
			{
				purpose: { type: "string", description: "変更か取消か", enum: ["change", "cancel"] },
				date,
				time,
				name,
				phone,
				code: { type: "string", description: "予約番号", maxLength: 20 },
			},
			["purpose"],
		),
		tool("change_booking", "変更の復唱に «はい» と言われた後にだけ、変更する", { readback_id: readbackId }, [
			"readback_id",
		]),
		tool("cancel_booking", "取消の復唱に «はい» と言われた後にだけ、取り消す", { readback_id: readbackId }, [
			"readback_id",
		]),
		tool(
			"add_to_waitlist",
			"満席のとき、キャンセル待ちに入れる。客が望んだときだけ",
			{ date, from: time, to: time, party_size: partySize },
			["date", "party_size"],
		),
		tool(
			"get_store_info",
			"店についての質問に、店が登録した文で答える。登録が無ければ «店の者から» と言う",
			{ topic: { type: "string", description: "聞かれたこと。客の言葉のまま", maxLength: 200 } },
			["topic"],
		),
		tool(
			"take_message",
			"店への伝言を残す",
			{
				kind: {
					type: "string",
					description:
						"callback=折り返し、late=遅刻、lost_item=忘れ物、sales=営業、large_party=大人数、allergy=重いアレルギー、other=その他",
					enum: MESSAGE_KINDS,
				},
				body: { type: "string", description: "伝言の中身", maxLength: 600 },
				urgent: { type: "boolean", description: "きょうの来店にかかわること" },
			},
			["kind", "body"],
		),
		tool(
			"transfer_or_end",
			"店の人へつなぐ、または通話を終える",
			{
				action: { type: "string", description: "transfer=つなぐ、end=終える", enum: ["transfer", "end"] },
				reason: { type: "string", description: "理由", maxLength: 200 },
			},
			["action"],
		),
	];
}

type Args = Record<string, string | number | boolean | string[] | undefined>;

function readArgs(definition: VoiceToolDefinition, input: unknown): Args | null {
	if (input === null || input === undefined) input = {};
	if (typeof input !== "object" || Array.isArray(input)) return null;
	const { properties, required } = definition.parameters;
	const args: Args = {};
	for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
		const field = Object.prototype.hasOwnProperty.call(properties, key) ? properties[key] : undefined;
		if (!field) return null;
		// 言われていない項目を null で埋めてくるモデルがある
		if (value === null || value === undefined) continue;
		if (!fits(field, value)) return null;
		args[key] = value as Args[string];
	}
	return required.every((key) => args[key] !== undefined) ? args : null;
}

function fits(field: Field, value: unknown): boolean {
	switch (field.type) {
		case "string":
			return (
				typeof value === "string" &&
				value.length <= (field.maxLength ?? 100) &&
				(!field.enum || field.enum.includes(value)) &&
				(!field.pattern || new RegExp(field.pattern).test(value))
			);
		case "integer":
			return typeof value === "number" && Number.isInteger(value) && value >= field.minimum && value <= field.maximum;
		case "boolean":
			return typeof value === "boolean";
		case "array":
			return (
				Array.isArray(value) &&
				value.length <= field.maxItems &&
				value.every((item) => typeof item === "string" && item.length <= field.items.maxLength)
			);
	}
}

// ---- 呼び出し ------------------------------------------------------------------

export type VoiceToolResult = {
	ok: boolean;
	code: string;
	/** 客にそのまま言える文 */
	say: Spoken | null;
	data: Record<string, unknown>;
};
export type VoiceToolRun = { session: VoiceSession; result: VoiceToolResult };

const ok = (code: string, say: Spoken | null, data: Record<string, unknown> = {}): VoiceToolResult => ({
	ok: true,
	code,
	say,
	data,
});
/** 店の人に渡すしかない断り。モデルは続けて take_message か transfer_or_end を呼ぶ */
const FOR_STAFF: readonly string[] = ["needs_staff", "system_down", "locked"];
const no = (code: string, say: Spoken | null, data: Record<string, unknown> = {}): VoiceToolResult => ({
	ok: false,
	code,
	say,
	data: FOR_STAFF.includes(code) ? { ...data, next: "take_message" } : data,
});

/** 客の発言（文字起こし）を記録する。復唱への返事は、ここで記録したものだけを見る */
export function noteCallerTurn(session: VoiceSession, text: string, env: VoiceEnv): VoiceSession {
	const s = copySession(session);
	if (!s.isEnded && text.trim() !== "") pushTurn(s, { speaker: "caller", text, atMs: env.nowMs });
	return s;
}

/** AI の発言（実際に話した文字起こし）を、話し終えたか・さえぎられたかと一緒に記録する */
export function noteAiTurn(
	session: VoiceSession,
	turn: { text: string; isInterrupted: boolean },
	env: VoiceEnv,
): VoiceSession {
	const s = copySession(session);
	if (s.isEnded || turn.text.trim() === "") return s;
	const seq = pushTurn(s, { speaker: "ai", text: turn.text, atMs: env.nowMs });
	settleAiTurn(s, seq, turn.isInterrupted, env);
	return s;
}

export async function runVoiceTool(
	session: VoiceSession,
	name: string,
	input: unknown,
	env: VoiceEnv,
): Promise<VoiceToolRun> {
	const s = copySession(session);
	const definition = voiceToolDefinitions(env.store).find((d) => d.name === name);
	if (!definition) return { session: s, result: no("unknown_tool", null) };
	const args = readArgs(definition, input);
	if (!args) return { session: s, result: no("bad_arguments", null) };
	if (s.isEnded) return { session: s, result: no("call_ended", null) };
	return { session: s, result: await run(definition.name, s, args, env) };
}

function run(
	name: VoiceToolName,
	s: VoiceSession,
	args: Args,
	env: VoiceEnv,
): Promise<VoiceToolResult> | VoiceToolResult {
	switch (name) {
		case "update_draft":
			return updateDraft(s, args, env);
		case "check_availability":
			return checkAvailability(s, args, env);
		case "hold_slot":
			return holdSlot(s, args, env);
		case "prepare_readback":
			return readBack(s, args.kind as ReadbackKind, env);
		case "confirm_booking":
			return confirm(s, "create", args.readback_id as string, env);
		case "change_booking":
			return confirm(s, "change", args.readback_id as string, env);
		case "cancel_booking":
			return confirm(s, "cancel", args.readback_id as string, env);
		case "find_reservations":
			return findReservations(s, args, env);
		case "add_to_waitlist":
			return addToWaitlist(s, args, env);
		case "get_store_info":
			return getStoreInfo(s, args, env);
		case "take_message":
			return takeMessage(s, args, env);
		case "transfer_or_end":
			return transferOrEnd(s, args, env);
	}
}

// ---- 控え ----------------------------------------------------------------------

/** 受けられる日か。受けられなければ断りの返事 */
function refuseDate(date: string, env: VoiceEnv): VoiceToolResult | null {
	const { store } = env;
	if (!isCalendarDate(date)) return no("no_such_date", JA.noSuchDate);
	const { serviceDate: today } = voiceClock(env.nowMs, store);
	if (date < today) return no("past_date", JA.pastDate);
	const lastDate = addDays(today, store.maxDaysAhead);
	if (date > lastDate) return no("too_far", JA.tooFar(lastDate), { last_date: lastDate });
	if (openPeriods(store, date).length === 0) {
		const near = openDaysNear(store, date, today);
		return no("closed", JA.closedDay(date, near), { near_dates: near });
	}
	return null;
}

/** 受けられる時刻か。朝の 7 時と聞いたつもりの 07:00 は、夜の 7 時かを確かめさせる */
function readTime(time: string, date: string, env: VoiceEnv): { minute: number } | VoiceToolResult {
	const { store } = env;
	const [hour, minute] = time.split(":").map(Number);
	const periods = openPeriods(store, date);
	if (minute > 59 || hour > 29) return no("no_such_time", JA.askTime);
	const asked = hour * 60 + minute;
	const isOpen = (at: number) => periods.some((p) => at >= p.startMinute && at <= p.lastEntryMinute);
	if (isOpen(asked) && asked % store.slotMinutes === 0) return { minute: asked };
	const resolved = resolveTime({ hour, minute, part: null, about: "exact" }, periods, store.slotMinutes);
	if (resolved.kind === "value") {
		return no("check_time", JA.checkTime(resolved.minute), { near_times: [formatMinute(resolved.minute)] });
	}
	if (resolved.kind === "ambiguous") {
		return no("check_time", JA.chooseTime(resolved.options), { near_times: resolved.options.map(formatMinute) });
	}
	return no("out_of_hours", JA.outsideHours(date, periods));
}

const describeDraft = (d: VoiceDraft) => ({
	date: d.serviceDate,
	time: d.minute === null ? null : formatMinute(d.minute),
	party_size: d.partySize,
	child_count: d.childCount,
	name: d.guestName,
	// 発信者の番号は、下 4 桁だけをモデルに見せる
	phone_last4: d.guestPhoneE164 === null ? null : lastFour(d.guestPhoneE164),
	seat_type: d.seatTypeId,
	course: d.courseId,
	allergies: d.allergies,
	request: d.requests.length === 0 ? null : d.requests.join("、"),
});

function next(s: VoiceSession, store: VoiceStore): { missing: BookingItem[]; say: Spoken | null } {
	const missing = s.purpose === "create" ? missingItems(s.draft, store) : [];
	return { missing, say: missing.length === 0 ? null : itemQuestion(missing[0], s, store) };
}

/** 新しい予約の控えを始める。取ったばかりの予約があるときは、どちらの話かを先に決める */
function begin(s: VoiceSession, intent: string | undefined): VoiceToolResult | null {
	if (s.purpose === "create" || s.purpose === "change") return null;
	if (s.target !== null && s.written.some((w) => w.reservationId === s.target!.id)) {
		if (intent === undefined) return no("which_purpose", JA.whichPurpose);
		if (intent === "change") {
			s.purpose = "change";
			s.draft = overlayChanges(EMPTY_DRAFT, s.target);
			return null;
		}
		const { guestName, guestPhoneE164, isPhoneChecked } = s.draft;
		s.draft = { ...EMPTY_DRAFT, guestName, guestPhoneE164, isPhoneChecked };
	}
	s.target = null;
	s.duplicate = "none";
	s.purpose = "create";
	return null;
}

/**
 * 聞き取った項目を控えへ入れる。1 つが受けられなくても、一緒に言われたほかの項目は控える。
 * 受けられない項目は «未定» に戻す。前の値を残すと、変えたいと言われた中身のまま復唱へ進めてしまう。
 */
function applySlot(s: VoiceSession, args: Args, env: VoiceEnv): VoiceToolResult | null {
	const d = s.draft;
	const { store } = env;
	const refused: VoiceToolResult[] = [];
	if (args.date !== undefined) {
		const refusal = refuseDate(args.date as string, env);
		if (refusal) refused.push(refusal);
		// 日が変わると受付の時間も変わる。前の時刻がその日に無ければ聞き直す
		else if (d.minute !== null && "ok" in readTime(formatMinute(d.minute), args.date as string, env)) d.minute = null;
		d.serviceDate = refusal ? null : (args.date as string);
	}
	if (args.time !== undefined) {
		const read =
			d.serviceDate === null ? no("date_first", JA.askDate) : readTime(args.time as string, d.serviceDate, env);
		if ("ok" in read) refused.push(read);
		d.minute = "ok" in read ? null : read.minute;
	}
	if (args.party_size !== undefined) {
		const partySize = args.party_size as number;
		const isTooLarge = partySize > store.maxParty;
		if (isTooLarge) refused.push(no("needs_staff", JA.largeParty, { reason: "large_party" }));
		d.partySize = isTooLarge ? null : partySize;
		if (d.childCount !== null && d.childCount >= partySize) d.childCount = null;
	}
	if (args.seat_type !== undefined) {
		d.seatTypeId = args.seat_type === ANY_SEAT ? null : (args.seat_type as string);
		markAsked(d, "seat");
	}
	if (args.course !== undefined) {
		if (args.course === NO_COURSE && store.ask.course === "required") {
			refused.push(no("course_required", JA.askCourse(store, true)));
		} else {
			d.courseId = args.course === NO_COURSE ? null : (args.course as string);
			markAsked(d, "course");
		}
	}
	return refused[0] ?? null;
}

const PHONE_WORDS = { too_short: JA.phoneTooShort, too_long: JA.phoneTooLong, bad_prefix: JA.phoneBadPrefix };

/** «サトウ様»«さとう» → «サトウ»。読みでなければ null */
function readName(name: string): string | null {
	const kana = toKatakana(foldName(name)).replace(/(?:様|サマ|サン)$/, "");
	return /^[ァ-ヶー]+$|^[a-z]+$/.test(kana) ? kana : null;
}

function updateDraft(s: VoiceSession, args: Args, env: VoiceEnv): VoiceToolResult {
	const undecided = begin(s, args.intent as string | undefined);
	if (undecided) return undecided;
	const d = s.draft;
	const slotRefusal = applySlot(s, args, env);
	const refused: VoiceToolResult[] = slotRefusal ? [slotRefusal] : [];
	let say: Spoken | null = null;
	if (args.child_count !== undefined) {
		const childCount = args.child_count as number;
		const isImpossible = d.partySize !== null && childCount >= d.partySize;
		if (isImpossible) refused.push(no("bad_child_count", JA.askChildCount));
		d.childCount = isImpossible ? null : childCount;
	}
	if (args.name !== undefined) {
		d.guestName = readName(args.name as string);
		if (d.guestName === null) refused.push(no("name_in_katakana", JA.askName));
	}
	if (args.phone === CALLER_PHONE) {
		if (s.callerPhoneE164 === null) refused.push(no("no_caller_phone", JA.askPhone));
		d.guestPhoneE164 = s.callerPhoneE164;
		d.isPhoneChecked = s.callerPhoneE164 !== null;
	} else if (args.phone !== undefined) {
		const checked = readPhone(args.phone as string);
		if (!checked.ok) refused.push(no("bad_phone", PHONE_WORDS[checked.why]));
		d.guestPhoneE164 = checked.ok ? checked.e164 : null;
		// 聞き違いかもしれないので、発信者の番号と違えば、復唱で全部の桁を読む
		d.isPhoneChecked = checked.ok && checked.e164 === s.callerPhoneE164;
	}
	if (args.allergies !== undefined) {
		const added = (args.allergies as string[])
			.map((item) => item.trim())
			.filter((item) => item !== "" && !d.allergies.includes(item));
		// «えびは大丈夫でした» と、いま客が言ったものだけを外す。モデルの申告だけでは外さない
		const heard = [...s.turns].reverse().find((t) => t.speaker === "caller")?.text ?? "";
		const cleared = hearAllergies(readSpeech(heard), { isAsked: true })?.cleared ?? [];
		d.allergies = [...d.allergies.filter((item) => !cleared.includes(item)), ...added];
		markAsked(d, "allergies");
		if (added.length > 0) say = JA.allergyNoted(added);
	}
	const request = (args.request as string | undefined)?.trim();
	if (request && !d.requests.includes(request)) {
		d.requests = [...d.requests, request];
		say ??= JA.noted;
	}
	const after = next(s, env.store);
	const data = { draft: describeDraft(d), missing: after.missing };
	if (refused.length > 0) return { ...refused[0], data: { ...refused[0].data, ...data } };
	return ok(after.missing.length === 0 ? "ready" : "updated", join(say, after.say), data);
}

/** «090-0000-1234» も «+81 90 0000 1234» も同じ番号として読む */
const readPhone = (phone: string) =>
	checkJapanesePhone(
		phone
			.trim()
			.replace(/^\+81[\s-]*0?/, "0")
			.replace(/\D/g, ""),
	);

const join = (a: Spoken | null, b: Spoken | null): Spoken | null =>
	a && b ? { text: a.text + b.text, speech: a.speech + b.speech } : (a ?? b);

// ---- 枠 ------------------------------------------------------------------------

const offersData = (offers: readonly SlotOffer[]) =>
	offers.map((o) => ({ date: o.serviceDate, time: formatMinute(o.minute), seat_type: o.seatTypeId }));

function refusedSlot(refusal: SlotRefusal, slot: VoiceSlot, wasLost: boolean, env: VoiceEnv): VoiceToolResult {
	const { store } = env;
	const reason: RejectReason = refusal.reason;
	const data = { alternatives: offersData(refusal.alternatives) };
	if (reason === "too_late") return no("needs_staff", JA.lastMinute, { reason: "last_minute" });
	if (reason === "party_out_of_range") return no("needs_staff", JA.largeParty, { reason: "large_party" });
	if (reason === "web_closed") return no("needs_staff", JA.receptionStopped, { reason: "reception_stopped" });
	if (reason === "course_unavailable" || reason === "course_cutoff" || reason === "course_sold_out") {
		return no("course_unavailable", JA.courseRefused);
	}
	if (refusal.alternatives.length > 0) {
		const words = wasLost ? JA.lostSlot : JA.fullWithOffers;
		return no(isFullReason(reason) ? "full" : "closed", words(refusal.alternatives, slot, store), data);
	}
	if (isFullReason(reason)) return no("full", JA.fullNoOffer(slot.serviceDate), data);
	return no("closed", JA.outsideHours(slot.serviceDate, openPeriods(store, slot.serviceDate)), data);
}

async function checkAvailability(s: VoiceSession, args: Args, env: VoiceEnv): Promise<VoiceToolResult> {
	// 控えを変えずに同じ検査を通すため、写しの下書きで試す
	const trial = copySession(s);
	trial.draft = { ...EMPTY_DRAFT };
	const refused = applySlot(trial, args, env);
	if (refused) return refused;
	const slot = slotOf(trial.draft)!;
	const changingReservationId = s.purpose === "change" ? (s.target?.id ?? null) : null;
	try {
		const answer = await env.ledger.checkAvailability({ slot, changingReservationId });
		return answer.status === "available"
			? ok("available", JA.available(slot, slot.partySize))
			: refusedSlot(answer, slot, false, env);
	} catch {
		return no("system_down", JA.systemDown);
	}
}

async function holdSlot(s: VoiceSession, args: Args, env: VoiceEnv): Promise<VoiceToolResult> {
	const refused = begin(s, undefined) ?? applySlot(s, args, env);
	if (refused) return refused;
	const problem = await secure(s, env);
	if (problem) return problem;
	const { missing, say } = next(s, env.store);
	return ok("held", say, { expires_at: new Date(s.hold!.expiresMs).toISOString(), missing });
}

/** 枠を押さえ、同じ日の予約がもう無いかを確かめる。どちらも済めば null */
async function secure(s: VoiceSession, env: VoiceEnv): Promise<VoiceToolResult | null> {
	const slot = slotOf(s.draft)!;
	const hold = await ensureHold(s, env);
	if (hold.status === "down") return no("system_down", JA.systemDown);
	if (hold.status === "refused") return refusedSlot(hold.refusal, slot, hold.wasLost, env);
	if (s.purpose !== "create" || s.duplicate === "separate") return null;
	const same = await findDuplicate(s, env);
	if (same === "down") return no("system_down", JA.systemDown);
	if (same === null) {
		s.duplicate = "none";
		return null;
	}
	if (s.duplicate === "unresolved") {
		// 追加だと決めるのは客の言葉。モデルの申告では進めない
		const askedSeq = [...s.turns].reverse().find((t) => t.speaker === "ai" && /追加/.test(t.text))?.seq;
		const answers = s.turns.filter((t) => askedSeq !== undefined && t.speaker === "caller" && t.seq > askedSeq);
		const last = answers.length === 0 ? null : hearDuplicateAnswer(readSpeech(answers[answers.length - 1].text));
		if (last === "separate") {
			s.duplicate = "separate";
			return null;
		}
	}
	s.duplicate = "unresolved";
	return no("duplicate", JA.askDuplicate);
}

// ---- 復唱と確定 ----------------------------------------------------------------

async function readBack(s: VoiceSession, kind: ReadbackKind, env: VoiceEnv): Promise<VoiceToolResult> {
	if (kind !== "create" && s.target === null) return no("identify_first", identityQuestion(s));
	if (kind === "create" && s.purpose !== "create")
		return no("missing", JA.askDateTime, { missing: missingItems(s.draft, env.store) });
	const allowed = { create: true, change: env.store.allowChange, cancel: env.store.allowCancel }[kind];
	if (!allowed) return no("needs_staff", kind === "change" ? JA.changeNotAccepted : JA.cancelNotAccepted);
	if (kind !== "cancel" && hasSevereAllergy(s)) return no("needs_staff", JA.severeAllergy, { reason: "allergy" });
	if (kind === "change" && (s.purpose !== "change" || !slotOf(s.draft)))
		s.draft = overlayChanges(EMPTY_DRAFT, s.target!);
	s.purpose = kind;
	if (kind !== "cancel") {
		if (kind === "create") {
			const { missing, say } = next(s, env.store);
			if (missing.length > 0) return no("missing", say, { missing });
		}
		const refused = await secure(s, env);
		if (refused) return refused;
	}
	const prepared = prepareReadback(s, env, kind);
	if (!prepared) return no("missing", JA.askPhone, { missing: ["phone"] });
	return ok("read_aloud", prepared.words, {
		readback_id: prepared.readback.id,
		// 2 回続けて数字を言い換えたら、モデルに話させず、この文をそのまま音声にする
		voice: prepared.readback.misreadCount >= MAX_MISREADS ? "server" : "model",
	});
}

const MAX_MISREADS = 2;

const hasSevereAllergy = (s: VoiceSession) =>
	s.turns.some((t, i) => {
		const isAsked = /アレルギー|召し上がれない/.test(s.turns[i - 1]?.text ?? "");
		return t.speaker === "caller" && hearAllergies(readSpeech(t.text), { isAsked })?.isSevere === true;
	});

async function confirm(
	s: VoiceSession,
	kind: ReadbackKind,
	readbackId: string,
	env: VoiceEnv,
): Promise<VoiceToolResult> {
	const result = await commitReadback(s, env, kind, readbackId);
	switch (result.status) {
		case "written": {
			s.purpose = null;
			const { answer, booking } = result;
			const isRequest = answer.status === "requested";
			const words = {
				create: isRequest ? JA.requested(booking) : JA.booked(booking, answer.code),
				change: isRequest ? JA.changeRequested : JA.changed(booking),
				cancel: isRequest ? JA.cancelRequested : JA.cancelled,
			}[kind];
			return ok(isRequest ? "requested" : { create: "booked", change: "changed", cancel: "cancelled" }[kind], words, {
				reservation_code: answer.code,
			});
		}
		case "dry_run":
			s.purpose = null;
			s.outcome = "info";
			return ok("dry_run", JA.dryRun);
		case "unknown":
			s.purpose = null;
			return no("unconfirmed", result.isNoted ? JA.unconfirmed : JA.unconfirmedAlone);
		case "refused":
			if (result.reason === "hold_expired" || result.reason === "full") return readBack(s, kind, env).then(asRetry);
			return no("needs_staff", result.reason === "deadline_passed" ? JA.deadlinePassed : JA.alreadyChanged, {
				reason: result.reason,
			});
		case "gate":
			return explainGate(s, kind, result.reasons, env);
	}
}

/** 作り直した復唱は «確定した» ではないので、ok のまま返さない */
const asRetry = (result: VoiceToolResult): VoiceToolResult =>
	result.ok ? { ...result, ok: false, code: "read_aloud_again" } : result;

function explainGate(
	s: VoiceSession,
	kind: ReadbackKind,
	reasons: readonly GateReason[],
	env: VoiceEnv,
): VoiceToolResult | Promise<VoiceToolResult> {
	const has = (...list: GateReason[]) => list.some((reason) => reasons.includes(reason));
	const data = { reasons };
	if (has("call_ended")) return no("call_ended", null, data);
	if (has("previous_uncertain")) return no("unconfirmed", JA.stillUnconfirmed, data);
	if (has("not_allowed"))
		return no("needs_staff", kind === "change" ? JA.changeNotAccepted : JA.cancelNotAccepted, data);
	if (has("identity_not_verified")) return no("identify_first", identityQuestion(s), data);
	if (has("party_too_large")) return no("needs_staff", JA.largeParty, data);
	if (has("duplicate_unresolved")) return no("duplicate", JA.askDuplicate, data);
	if (has("said_no", "answer_changes")) return no("said_change", JA.whatIsWrong, data);
	// 復唱は正しく話せていて、返事だけが足りない
	if (reasons.every((reason) => reason === "no_answer" || reason === "not_yes"))
		return no("need_yes", JA.yesOrNo, data);
	return readBack(s, kind, env)
		.then(asRetry)
		.then((result) => ({ ...result, data: { ...result.data, reasons } }));
}

// ---- 変更・取消の相手 ------------------------------------------------------------

async function findReservations(s: VoiceSession, args: Args, env: VoiceEnv): Promise<VoiceToolResult> {
	const purpose = args.purpose as "change" | "cancel";
	const isAllowed = purpose === "change" ? env.store.allowChange : env.store.allowCancel;
	if (!isAllowed) return no("needs_staff", purpose === "change" ? JA.changeNotAccepted : JA.cancelNotAccepted);
	if (args.date !== undefined && !isCalendarDate(args.date as string)) return no("no_such_date", JA.noSuchDate);
	const phone = args.phone === undefined ? null : readPhone(args.phone as string);
	const time = args.time === undefined ? null : (args.time as string).split(":").map(Number);
	const { evidence } = s;
	s.evidence = {
		code: (args.code as string | undefined)?.trim() || evidence.code,
		phoneE164: phone?.ok ? phone.e164 : evidence.phoneE164,
		serviceDate: (args.date as string | undefined) ?? evidence.serviceDate,
		isDayOnly: false,
		minutes: time === null ? evidence.minutes : [time[0] * 60 + time[1]],
		guestName: args.name === undefined ? evidence.guestName : readName(args.name as string),
	};
	if (s.purpose !== purpose) s.draft = { ...EMPTY_DRAFT };
	s.purpose = purpose;
	// 探し直して見つからなければ、前に見つけた予約も変えない
	s.target = null;
	switch (await identifyBooking(s, env)) {
		case "found":
			s.draft = purpose === "change" ? overlayChanges(EMPTY_DRAFT, s.target!) : s.draft;
			return ok("found", purpose === "change" ? JA.askChange : null, {
				booking: describeDraft(overlayChanges(EMPTY_DRAFT, s.target!)),
			});
		case "need_evidence":
			return no("need_evidence", identityQuestion(s), { missing: identityGaps(s.evidence, s.callerPhoneE164) });
		// 本人と決まるまで、何件あるか・いつの予約かを返さない
		case "many":
			return no("many", JA.askWhichBooking);
		case "failed":
			return no("not_verified", JA.identityFailed);
		case "locked":
			return no("locked", JA.identityLocked);
		case "down":
			return no("system_down", JA.systemDown);
	}
}

// ---- そのほか --------------------------------------------------------------------

async function addToWaitlist(s: VoiceSession, args: Args, env: VoiceEnv): Promise<VoiceToolResult> {
	const date = args.date as string;
	const refused = refuseDate(date, env);
	if (refused) return refused;
	const partySize = args.party_size as number;
	if (partySize > env.store.maxParty) return no("needs_staff", JA.largeParty, { reason: "large_party" });
	const phoneE164 = phoneOf(s);
	if (phoneE164 === null) return no("missing", JA.askPhone, { missing: ["phone"] });
	const periods = openPeriods(env.store, date);
	const first = Math.min(...periods.map((p) => p.startMinute));
	const last = Math.max(...periods.map((p) => p.lastEntryMinute));
	const minuteOf = (time: unknown, fallback: number) => {
		if (time === undefined) return fallback;
		const [hour, minute] = (time as string).split(":").map(Number);
		return Math.min(last, Math.max(first, hour * 60 + minute));
	};
	const [fromMinute, toMinute] = [minuteOf(args.from, first), minuteOf(args.to, last)];
	if (fromMinute > toMinute) return no("bad_arguments", JA.askTime);
	try {
		await env.ledger.addToWaitlist({
			callId: s.callId,
			serviceDate: date,
			fromMinute,
			toMinute,
			partySize,
			guestName: s.draft.guestName,
			phoneE164,
		});
	} catch {
		return no("system_down", JA.systemDown);
	}
	s.outcome = "waitlisted";
	s.purpose = null;
	return ok("waitlisted", JA.waitlisted(date, partySize));
}

async function getStoreInfo(s: VoiceSession, args: Args, env: VoiceEnv): Promise<VoiceToolResult> {
	const topic = `${(args.topic as string).replace(/[?？。]+$/, "")}ですか`;
	const question = hearQuestion(readSpeech(topic), env.store.facts, foldName);
	if (question?.kind === "fact") return ok("fact", { text: question.answer, speech: question.answer });
	if (question?.kind === "hours" || /営業|時間|定休|休み/.test(topic)) return ok("hours", hoursWords(env.store));
	const isNoted = await leaveQuestion(s, env, args.topic as string);
	return no("unknown", isNoted ? JA.unknownFact : JA.unknownFactAlone);
}

async function takeMessage(s: VoiceSession, args: Args, env: VoiceEnv): Promise<VoiceToolResult> {
	const kind = args.kind as MessageKind;
	if (kind !== "sales" && phoneOf(s) === null) return no("missing", JA.askMessagePhone, { missing: ["phone"] });
	const body = [args.body as string, summarize(s, env.store)].filter(Boolean).join(" / ");
	const isUrgent = args.urgent === true || kind === "late" || kind === "allergy";
	if (!(await leaveMessage(s, env, { kind, body, isUrgent }))) return no("system_down", JA.messageFailed);
	if (s.written.length === 0) s.outcome = kind === "sales" ? "sales" : "message";
	s.purpose = null;
	return ok("noted", kind === "sales" ? JA.salesTaken : JA.messageTaken);
}

async function transferOrEnd(s: VoiceSession, args: Args, env: VoiceEnv): Promise<VoiceToolResult> {
	if (args.action === "end") {
		await endCall(s, env, null);
		return ok("ended", JA.goodbye);
	}
	// 営業電話で店の電話を鳴らさない。モデルが言いくるめられても、つなぐ前にここで止める
	const isSales =
		s.outcome === "sales" || s.turns.some((t) => t.speaker === "caller" && hearPurpose(readSpeech(t.text)) === "sales");
	if (isSales) return no("sales", JA.askSales);
	if (!env.canTransfer) return no("no_answer", JA.noAnswer);
	const reason = (args.reason as string | undefined) ?? "";
	const body = [reason, summarize(s, env.store)].filter(Boolean).join(" / ");
	const isNoted = await leaveMessage(s, env, {
		kind: "callback",
		body: body || "店の者をご希望です。",
		isUrgent: false,
	});
	const answer = await env.ledger.transfer({ callId: s.callId, reason: "callback" }).catch(() => null);
	if (answer?.status !== "connected") return no("no_answer", JA.noAnswer, { is_noted: isNoted });
	await endCall(s, env, "transferred");
	return ok("connected", null);
}
