/**
 * #2194 電話の AI（`/v1/business/stores/:storeId/voice`）の入出力。
 *
 * 【設計】
 * - 許可した利用者にだけ開く。`business.feature_flags` に VOICE_FEATURE の行が無い人には、どの API も 404。
 * - 会話の途中の状態はサーバーだけが持つ。端末は «話した言葉» と «どこまで聞いたか» だけを送り、
 *   予約の中身・復唱の文・仮押さえは受け取って表示するだけにする（書き換えて送っても台帳に届かない）。
 * - 返事に出す下書きは、復唱で客に読み上げる内容と同じ範囲。本人と確かめる前の予約は出さない。
 */
import { z } from "zod";
import type { MessageKind, VoiceOutcome, VoicePurpose } from "../domain/voice/types";
import { idSchema, optionalTextSchema, pageInput, queryList, textSchema, type Page } from "./common";

export { VOICE_FEATURE } from "../domain/voice/feature";

const e164 = z.string().regex(/^\+[1-9]\d{6,14}$/);

// ---- 設定 --------------------------------------------------------------------

export const CONFIRM_MODES = ["test", "request", "auto"] as const;
export type VoiceConfirmMode = (typeof CONFIRM_MODES)[number];
export const SPEAKING_RATES = ["slow", "normal", "fast"] as const;
export type SpeakingRate = (typeof SPEAKING_RATES)[number];

export const MAX_FACTS = 30;
export const MAX_TRANSFER_HOURS = 7;
const minute = z.number().int().min(0).max(2880);
/** 店の人の電話につなぐ時間。空なら、つなぎ先があるかぎりいつでも */
const transferHoursSchema = z
	.object({
		/** 0 = 日曜 … 6 = 土曜 */
		daysOfWeek: z.array(z.number().int().min(0).max(6)).min(1).max(7),
		startMinute: minute,
		endMinute: minute,
	})
	.refine((hours) => hours.startMinute < hours.endMinute, { path: ["endMinute"], message: "invalid_range" });
/** 店のページに無くて、電話で聞かれたら答えること */
const factSchema = z.object({
	/** 客が言いそうな言葉。どれか 1 つが入っていれば、この答えを返す */
	keywords: z.array(textSchema(20)).min(1).max(8),
	answer: textSchema(200),
});
export type VoiceFactInput = z.output<typeof factSchema>;

export const voiceSettingsInput = z.object({
	/** 読んだときの番号。まだ保存したことが無ければ 0 */
	lockNo: z.number().int().min(0),
	confirmMode: z.enum(CONFIRM_MODES),
	/** 電話で名乗る店の名前。空なら店名 */
	greetingName: optionalTextSchema(60),
	greetingExtra: optionalTextSchema(80),
	/** これより多い人数は店の人へ。空ならネット予約の上限と同じ */
	maxParty: z.number().int().min(1).max(100).nullable(),
	/** 予約を受けるときに聞くこと。required は、答えが決まるまで先へ進まない（コースだけの店） */
	ask: z.object({
		children: z.enum(["skip", "ask"]),
		seat: z.enum(["skip", "ask"]),
		course: z.enum(["skip", "ask", "required"]),
		allergies: z.enum(["skip", "ask"]),
	}),
	allowChange: z.boolean(),
	allowCancel: z.boolean(),
	transferPhoneE164: e164.nullable(),
	transferHours: z.array(transferHoursSchema).max(MAX_TRANSFER_HOURS),
	facts: z.array(factSchema).max(MAX_FACTS),
	/** 会話の文字の記録を残す日数 */
	transcriptDays: z.number().int().min(1).max(365),
	/** 読み上げの声の名前。空なら端末の標準の声 */
	voiceName: optionalTextSchema(100),
	speakingRate: z.enum(SPEAKING_RATES),
});
export type VoiceSettingsInput = z.output<typeof voiceSettingsInput>;

export type VoiceSettings = VoiceSettingsInput & {
	storeName: string;
	/** 練習用の店。試した予約が、この店の台帳に実際に入る */
	isPractice: boolean;
	/** ネット予約の受付。止めている間は、電話の AI も予約を受けない */
	reception: "open" | "paused" | "off";
	webMaxParty: number;
	/** 店のページに書いてあって、そのまま答えること */
	pageFacts: readonly { label: string; answer: string }[];
};

/** 試す画面に要る分だけの設定。設定を変える権限が無い店長も読む */
export type VoiceTrialSetup = Pick<VoiceSettings, "isPractice" | "reception" | "voiceName" | "speakingRate"> & {
	/** 実際に使う確定方法。練習用ではない店では、いつも test */
	confirmMode: VoiceConfirmMode;
};

// ---- 通話 --------------------------------------------------------------------

/** 通話の ID は画面が作る。同じ ID の 2 回目は、もう始まっている通話を返す */
export const startVoiceCallInput = z.object({
	id: idSchema,
	/** 発信者の番号。null は非通知 */
	callerPhoneE164: e164.nullable(),
});
export type StartVoiceCallInput = z.output<typeof startVoiceCallInput>;

export const voiceTurnInput = z
	.object({
		/** 送り直しを見分ける ID */
		requestId: idSchema,
		/** 端末が見ている最後の発言の番号。ほかの端末が先に進めていれば VOICE_CALL_MOVED_ON */
		afterSeq: z.number().int().min(0),
		event: z.enum(["heard", "silence"]),
		text: z.string().trim().max(500).default(""),
		/** 音声認識のほかの候補 */
		alternatives: z.array(z.string().trim().min(1).max(500)).max(4).default([]),
		/** AI が話し終える前に話し始めたか */
		cutIn: z.boolean(),
	})
	.refine((turn) => turn.event === "silence" || turn.text !== "", { path: ["text"], message: "required" });
export type VoiceTurnInput = z.output<typeof voiceTurnInput>;

export const rateVoiceCallInput = z.object({
	rating: z.enum(["good", "bad"]).nullable(),
	note: optionalTextSchema(1000),
});
export type RateVoiceCallInput = z.output<typeof rateVoiceCallInput>;

export const VOICE_OUTCOMES = [
	"booked",
	"requested",
	"changed",
	"cancelled",
	"waitlisted",
	"message",
	"transferred",
	"info",
	"sales",
	"abandoned",
	"error",
] as const satisfies readonly VoiceOutcome[];
export const voiceCallListInput = pageInput.extend({ outcome: queryList(VOICE_OUTCOMES).optional() });
export type VoiceCallListInput = z.output<typeof voiceCallListInput>;

export type VoiceTurnView = {
	seq: number;
	speaker: "caller" | "ai" | "system";
	text: string;
	/** 読み上げに渡す文（«7時» を «シチジ» と書いたもの）。いま返した発言だけに付く */
	speech: string | null;
	isInterrupted: boolean;
	/** 通話が始まってからの長さ */
	atMs: number;
};
/** AI がいま控えている内容 */
export type VoiceDraftView = {
	serviceDate: string | null;
	minute: number | null;
	partySize: number | null;
	childCount: number | null;
	seatTypeName: string | null;
	courseName: string | null;
	guestName: string | null;
	/** 番号の下 4 桁 */
	phoneLast4: string | null;
	allergies: readonly string[];
	requests: readonly string[];
	/** 台帳で押さえている仮の予約。お試しのとき・まだ押さえていないときは null */
	holdReservationId: string | null;
	/** 仮押さえの期限。押さえていなければ null */
	holdExpiresMs: number | null;
};
export type VoiceMessageView = { kind: MessageKind; body: string; isUrgent: boolean };
export type VoiceWrittenView = {
	kind: "create" | "change" | "cancel";
	reservationId: string;
	code: string;
	/** 店の返事を待っている */
	isRequest: boolean;
	serviceDate: string;
};

export type VoiceCallSummary = {
	id: string;
	channel: "browser" | "phone";
	/** お試しの通話。台帳・受付箱には何も書いていない */
	isDryRun: boolean;
	startedMs: number;
	endedMs: number | null;
	purpose: VoicePurpose | null;
	outcome: VoiceOutcome | null;
	/** 用件の要点。保存期間を過ぎると null */
	summary: string | null;
	/** 見る権限が無い・非通知・保存期間を過ぎたときは null */
	callerPhoneE164: string | null;
	reservation: { id: string; serviceDate: string; code: string } | null;
	rating: "good" | "bad" | null;
	/** 保存期間を過ぎて、会話の内容を消した */
	isPurged: boolean;
};
export type VoiceCallList = Page<VoiceCallSummary>;

export type VoiceCall = VoiceCallSummary & {
	confirmMode: VoiceConfirmMode;
	turns: readonly VoiceTurnView[];
	/** 通話中だけ */
	draft: VoiceDraftView | null;
	written: readonly VoiceWrittenView[];
	/** 店へ残した伝言 */
	messages: readonly VoiceMessageView[];
	ratingNote: string | null;
	/** 会話の内容を消す日時 */
	purgeAfterMs: number | null;
};
