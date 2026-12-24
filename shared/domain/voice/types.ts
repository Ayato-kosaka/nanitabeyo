/**
 * #2194 電話の受け答えの型。
 *
 * 【設計】
 * - 会話の途中の状態（VoiceSession）は **そのまま JSON にできる値だけ** で持つ。1 往復ごとに別のサーバーが
 *   受けても続きから始められるようにするため（関数・Date・Set を入れない）。
 * - 台帳は VoiceLedger という «道具» として受け取る。ここに実装は持たない。模擬（mockLedger.ts）と
 *   本物（API）を差し替えても、会話と確定の判断は 1 行も変わらない。
 * - ⚠️ 下書き・発言・伝言には客の氏名・電話・アレルギーが入る。ログ・Realtime・外部へ出さない。
 */
import type { CalendarOverride, HolidayRule, RejectReason, ServicePeriod } from "../availability";
import type { DateScope } from "./hearDate";

/** 画面に出す文と、読み上げに渡す文。«7時» を «シチジ» と読ませないために分ける */
export type Spoken = { text: string; speech: string };

// ---- 店の設定 ----------------------------------------------------------------

export type VoiceSeatType = { id: string; name: string; aliases: readonly string[] };
export type VoiceCourse = {
	id: string;
	name: string;
	aliases: readonly string[];
	/** 品数。名前が似ているコースを区別するのに使う */
	itemCount: number | null;
	/** 1 人あたり。«一番高いの» を当てるためだけに使い、金額は言わない */
	priceAmount: number | null;
};
/** 店が登録した «答えてよいこと»。無いことは «店の者から» と答える */
export type VoiceFact = { topic: string; keywords: readonly string[]; answer: string };
export type AskLevel = "skip" | "ask" | "required";
export const ASK_ITEMS = ["children", "seat", "course", "allergies"] as const;
export type AskItem = (typeof ASK_ITEMS)[number];

/**
 * 会話に要る店の設定。受付時間・枠・コースは `booking` の設定から、残りは `voice.voice_settings` から作る。
 * 同じ値を 2 か所に持たないため、保存せずに通話のたびに組み立てる。
 */
export type VoiceStore = {
	id: string;
	name: string;
	/** 店名の読み。無ければ name をそのまま読ませる */
	nameReading: string | null;
	greetingExtra: string | null;
	timeZone: string;
	/** 1 日の区切り。29 なら翌 5:00 までが前日の営業 */
	dayEndHour: number;
	slotMinutes: number;
	periods: readonly ServicePeriod[];
	/** 臨時休業・特別営業。営業日 → その日の上書き */
	overrides: Readonly<Record<string, readonly CalendarOverride[]>>;
	holidayRule: HolidayRule;
	/** AI が受ける人数の上限。超えたら人へ */
	maxParty: number;
	maxDaysAhead: number;
	/** test: 予約を作らない / request: 店が承認する / auto: そのまま確定 */
	confirmMode: "test" | "request" | "auto";
	seatTypes: readonly VoiceSeatType[];
	courses: readonly VoiceCourse[];
	ask: Readonly<Record<AskItem, AskLevel>>;
	facts: readonly VoiceFact[];
	allowChange: boolean;
	allowCancel: boolean;
	/** 取消の決まり（取消料など）。取消の復唱の前に読む */
	cancelPolicy: string | null;
	isRecording: boolean;
};

// ---- 予約の中身 --------------------------------------------------------------

/** 枠。仮押さえはこの 6 つが 1 つでも違えば別物として扱う */
export type VoiceSlot = {
	/** 店の営業日。深夜 1 時は前日の 25:00（minute = 1500） */
	serviceDate: string;
	minute: number;
	partySize: number;
	childCount: number;
	seatTypeId: string | null;
	courseId: string | null;
};

/** 復唱して確定する中身。復唱の文・関所・台帳への書き込みは、すべてこれ 1 つから作る */
export type BookingSnapshot = VoiceSlot & {
	/** カタカナが分かればカタカナ。聞き取れなかったときは null（電話で探せるので止めない） */
	guestName: string | null;
	guestPhoneE164: string;
	allergies: readonly string[];
	/** 席の希望・記念日など。約束せずに店へ伝える */
	request: string | null;
};

export type DayPart = "morning" | "am" | "noon" | "pm" | "evening" | "night" | "late";
/** 時刻の言い方。日付（＝その日の受付時間）が決まるまで、何時のことかは決められない */
export type TimeWords = {
	hour: number;
	minute: number;
	part: DayPart | null;
	about: "exact" | "around" | "after" | "before";
};

/** 聞き取りの途中。null はまだ聞いていない */
export type VoiceDraft = {
	serviceDate: string | null;
	timeWords: TimeWords | null;
	minute: number | null;
	partySize: number | null;
	/** 変更で «1 人増えます»«30 分遅く» と言われたぶん。元の予約が分かってから足す */
	partyDelta: number | null;
	minuteShift: number | null;
	childCount: number | null;
	/** null は «希望なし» と «まだ聞いていない» の両方。どちらかは asked が持つ */
	seatTypeId: string | null;
	courseId: string | null;
	guestName: string | null;
	guestPhoneE164: string | null;
	/** 番号をその場で確かめたか。まだなら、復唱で全桁を読む */
	isPhoneChecked: boolean;
	allergies: readonly string[];
	requests: readonly string[];
	/** もう聞いた（または客が先に言った）項目 */
	asked: readonly string[];
};

// ---- 台帳（道具） ------------------------------------------------------------

export type SlotOffer = { serviceDate: string; minute: number; seatTypeId: string | null };
export type SlotRefusal = {
	status: "unavailable";
	reason: RejectReason;
	/** 近い代わりの枠。並べ方は offers.ts の pickAlternatives（最大 3 つ） */
	alternatives: readonly SlotOffer[];
};
export type AvailabilityAnswer = { status: "available" } | SlotRefusal;
export type HoldAnswer = { status: "held"; holdId: string; expiresMs: number } | SlotRefusal;

/** 台帳にある予約。本人と確かめる前に、中身を客へもモデルへも出さない */
export type LedgerBooking = BookingSnapshot & {
	id: string;
	code: string;
	/** 変えるたびに増える番号。復唱の後に店が変えていたら、書き込みを断るために送る */
	lockNo: number;
};

export type WriteRefusal = "hold_expired" | "full" | "deadline_passed" | "already_changed" | "not_found";
export type WriteAnswer =
	/** lockNo は書いた後の番号 */
	| { status: "confirmed" | "requested"; reservationId: string; code: string; lockNo: number }
	| { status: "refused"; reason: WriteRefusal };

export type MessageKind =
	| "callback"
	| "late"
	| "lost_item"
	| "sales"
	| "large_party"
	| "allergy"
	| "last_minute"
	| "duplicate"
	| "dropped"
	| "unconfirmed"
	| "other";
export type VoiceMessage = {
	callId: string;
	/** 送り直しても 1 件にするための鍵 */
	idempotencyKey: string;
	kind: MessageKind;
	body: string;
	isUrgent: boolean;
	phoneE164: string | null;
	guestName: string | null;
	reservationId: string | null;
};

/**
 * 会話が台帳へ頼むことの全部。
 *
 * 【設計】
 * - 約束は 3 つ。① 書き込みは idempotencyKey が同じなら 1 回だけ効き、2 回目は 1 回目と同じ答えを返す
 *   ② 決まらなかった（時間切れ・通信の失敗）ときは **例外を投げる**。refused は «断った» と分かったときだけ
 *   ③ 取消は、店の受付箱にも出す（発信者の番号は偽装できるため）。
 * - 店の ID は渡さない。どの店の台帳かは、作る側が閉じ込める（モデルに店を選ばせない）。
 */
export interface VoiceLedger {
	checkAvailability(input: { slot: VoiceSlot; changingReservationId: string | null }): Promise<AvailabilityAnswer>;
	/** replacesHoldId の仮押さえは、新しい枠が取れたときだけ手放す */
	holdSlot(input: {
		callId: string;
		slot: VoiceSlot;
		replacesHoldId: string | null;
		changingReservationId: string | null;
	}): Promise<HoldAnswer>;
	/** 延ばせなければ null（もう切れている） */
	extendHold(holdId: string): Promise<{ expiresMs: number } | null>;
	releaseHold(holdId: string): Promise<void>;
	confirmBooking(input: {
		callId: string;
		idempotencyKey: string;
		holdId: string;
		booking: BookingSnapshot;
		mode: "request" | "auto";
	}): Promise<WriteAnswer>;
	/** これからの予約だけ。番号は全桁一致、code は完全一致。どちらかに当たるもの */
	findBookings(input: { phoneE164: string | null; code: string | null }): Promise<readonly LedgerBooking[]>;
	changeBooking(input: {
		callId: string;
		idempotencyKey: string;
		reservationId: string;
		lockNo: number;
		holdId: string;
		booking: BookingSnapshot;
		mode: "request" | "auto";
	}): Promise<WriteAnswer>;
	cancelBooking(input: {
		callId: string;
		idempotencyKey: string;
		reservationId: string;
		lockNo: number;
	}): Promise<WriteAnswer>;
	/** 時間切れのあと «書けていたか» を確かめる */
	findByIdempotencyKey(idempotencyKey: string): Promise<WriteAnswer | null>;
	addToWaitlist(input: {
		callId: string;
		serviceDate: string;
		fromMinute: number;
		toMinute: number;
		partySize: number;
		guestName: string | null;
		phoneE164: string;
	}): Promise<{ ticketNo: number | null }>;
	takeMessage(message: VoiceMessage): Promise<void>;
	/** 店の人の電話を鳴らす。呼ぶ前に要点を takeMessage で残してある */
	transfer(input: { callId: string; reason: string }): Promise<{ status: "connected" | "no_answer" }>;
}

/** 会話を 1 つ進めるときに外から渡すもの。時計・乱数・通信は全部ここにある */
export type VoiceEnv = {
	store: VoiceStore;
	ledger: VoiceLedger;
	nowMs: number;
	newId: () => string;
	/** いま店の人へつなげるか（転送先があり、つなぐ時間帯の中） */
	canTransfer: boolean;
};

// ---- 通話の状態 --------------------------------------------------------------

export type VoiceTurn = { seq: number; speaker: "caller" | "ai"; text: string; atMs: number; isInterrupted: boolean };

export type ReadbackKind = "create" | "change" | "cancel";
export type ReadbackStatus = "prepared" | "spoken" | "interrupted" | "mismatch" | "accepted" | "rejected" | "stale";
export type Readback = {
	id: string;
	kind: ReadbackKind;
	snapshot: BookingSnapshot;
	/** 変更の前。change のときだけ */
	before: BookingSnapshot | null;
	text: string;
	speech: string;
	/** 番号をまだ確かめていないので、全部の桁を読む復唱か。下 4 桁だけを話しても通さない */
	readsAllDigits: boolean;
	status: ReadbackStatus;
	/** 最後まで読み終えた発言の番号。これより後の «はい» だけを数える */
	spokenSeq: number | null;
	/** モデルが数字を言い換えた回数。2 回で、モデルに話させるのをやめる */
	misreadCount: number;
	acceptedSeq: number | null;
};

export type VoiceHold = { id: string; slot: VoiceSlot; expiresMs: number };

export type IdentityEvidence = {
	code: string | null;
	phoneE164: string | null;
	serviceDate: string | null;
	/** «27 日» とだけ言い、何月かを言っていない。来月の 27 日の予約のこともある */
	isDayOnly: boolean;
	/** その時刻を指しうる分（«7 時» は朝と夜）。空は «言っていない» */
	minutes: readonly number[];
	guestName: string | null;
};

export type VoicePurpose = "create" | "change" | "cancel" | "availability" | "waitlist";
export type VoiceOutcome =
	| "booked"
	| "requested"
	| "changed"
	| "cancelled"
	| "waitlisted"
	| "message"
	| "transferred"
	| "info"
	| "sales"
	| "abandoned"
	| "error";

export type VoiceSession = {
	version: 1;
	callId: string;
	/** 届いた発信者の番号。非通知は null */
	callerPhoneE164: string | null;
	startedMs: number;
	purpose: VoicePurpose | null;
	draft: VoiceDraft;
	hold: VoiceHold | null;
	/** 最後のものだけが有効。前のものは記録のために残す */
	readbacks: readonly Readback[];
	/** 本人と確かめた予約（変更・取消の相手） */
	target: LedgerBooking | null;
	/** 本人確認のために客が言ったこと。何回かに分けて言ってもよい */
	evidence: IdentityEvidence;
	/** 本人確認に外れた回数。3 回でその通話では探せない */
	identityFailures: number;
	/** 店へ残そうとした伝言の数。同じ番に 2 つ残しても、鍵が重ならないようにする */
	messageCount: number;
	/** 店に届いた最後の伝言。同じ話を繰り返されても、同じ伝言を受付箱に積まない */
	lastMessage: string | null;
	/** 同じ人・同じ日の予約への答え。unresolved のあいだは確定できない */
	duplicate: "none" | "unresolved" | "separate";
	turns: readonly VoiceTurn[];
	/** この通話で書けたもの */
	written: readonly { kind: ReadbackKind; reservationId: string; code: string; isRequest: boolean }[];
	/** 書けたか分からないままの操作がある。あるあいだは «お取りしました» と言わず、次の確定も受けない */
	isUncertain: boolean;
	outcome: VoiceOutcome | null;
	isEnded: boolean;
	/** 規則の会話だけが使う。音声モデルの通話では使わない */
	dialogue: DialogueState;
};

export type DialogueState = {
	asking: Asking;
	/** 1 度に 1 つだけ聞くため、後に回した確かめごと */
	pending: readonly Asking[];
	/** 直前に言い直した項目。«違います» と言われたらこれを聞き直す */
	restated: readonly DraftField[];
	/** 続けて聞き取れなかった回数 */
	misses: number;
	/** 本人確認のために聞いた回数 */
	identityAsks: number;
	silences: number;
	nameMisses: number;
	/** 途中でさえぎられた復唱の数 */
	cutReadbacks: number;
	/** 暴言に、受けられないと伝えたことがある。続けば電話を終える */
	hasWarned: boolean;
	/** 話が進まず、店へ渡したことがある。その後も進まなければ、電話を終える */
	hasGivenUp: boolean;
	/** «来週»«2 月» とだけ言われた幅。日が決まるまで、次の発言の «9 日»«金曜» をこの中で読む */
	dateScopes: readonly DateScope[];
};

export type DraftField = "date" | "time" | "party" | "seat" | "course" | "name" | "phone";

/** 直前に聞いたこと。«7» が時刻か人数か、«はい» が何への返事かは、これで決まる */
export type Asking =
	| { what: "purpose" }
	| { what: "date" }
	/** options[0] を «◯◯でよろしいですか» と聞いている */
	| { what: "dateCheck"; options: readonly string[] }
	/** どちらかを選んでもらう。«はい» では決まらない */
	| { what: "dateChoice"; options: readonly string[] }
	| { what: "time" }
	| { what: "timeCheck"; options: readonly number[] }
	| { what: "timeChoice"; options: readonly number[] }
	| { what: "party" }
	/** childCount が null なら、全部の人数だけを確かめている */
	| { what: "partyCheck"; options: readonly { partySize: number; childCount: number | null }[] }
	| { what: "children" }
	| { what: "childCount" }
	| { what: "seat" }
	| { what: "course" }
	| { what: "courseCheck"; options: readonly string[] }
	| { what: "name" }
	| { what: "nameCheck"; name: string }
	| { what: "callerPhone" }
	| { what: "phone" }
	| { what: "phoneCheck"; phoneE164: string }
	| { what: "allergies" }
	| { what: "slot"; options: readonly SlotOffer[] }
	| { what: "waitlist" }
	| { what: "duplicate" }
	| { what: "readback" }
	/** 答えたあと «ご予約もなさいますか» */
	| { what: "bookAfterAnswer" }
	/** «9 日に予約した佐藤ですが»。変更か取消かを聞いている */
	| { what: "existing" }
	| { what: "identity" }
	| { what: "changeWhat" }
	| { what: "messageBody"; kind: MessageKind; isUrgent: boolean }
	| { what: "messagePhone"; kind: MessageKind; isUrgent: boolean; body: string }
	| { what: "lateMinutes" }
	| { what: "anythingElse" };
