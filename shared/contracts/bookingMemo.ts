/**
 * #2282 電話のメモから予約を登録するときの、録音の変換と読み取りの補完の入出力。
 *
 * 【設計】
 * - メモの読み取り（shared/domain/bookingMemo）は端末の中だけで行い、メモの文はサーバーへ送らない。
 *   サーバーを使うのは、録音を文字に変換するときと、設定がある場合の補完だけ。
 * - 録音も変換した文も保存しない。サーバーは変換の間だけメモリに置く。
 * - 予約の登録は、いつもの台帳の操作（mutations）で行う。ここには登録の処理を置かない。
 */
import { z } from "zod";
import { COMPLETABLE, type CompletionResult } from "../domain/bookingMemo";
import { dateSchema, idSchema } from "./common";

/** ブラウザが録音に使う形式。iPhone・iPad は mp4、ほかは webm か ogg */
export const RECORDING_TYPES = ["audio/webm", "audio/mp4", "audio/ogg", "audio/wav"] as const;
export const MAX_RECORDING_BYTES = 5 * 1024 * 1024;
/** 1 回の録音の長さ。予約の内容を復唱する時間として足りる */
export const MAX_RECORDING_SECONDS = 60;
export const MAX_TRANSCRIPTIONS_PER_DAY = 300;
export const MAX_COMPLETIONS_PER_DAY = 300;

/** `GET booking-memo` */
export type BookingMemoSupport = {
	/** `sample` は、録音の内容によらず見本の文を返す（動作確認用） */
	recording: "off" | "sample" | "on";
	hasCompletion: boolean;
};

/** `POST booking-memo/transcriptions`（本文は録音） */
export type MemoTranscription = {
	/** 聞き取れなければ空 */
	text: string;
	isSample: boolean;
};

/** `POST booking-memo/completions`。氏名・電話番号を伏せた文だけを受け付ける */
export const completeMemoInput = z.object({
	text: z
		.string()
		.min(1)
		.max(1000)
		.refine((text) => !/\d(?:[^\d\n]?\d){5,}/.test(text), "PHONE_IN_TEXT"),
	today: dateSchema,
	wanted: z.array(z.enum(COMPLETABLE)).min(1),
	courses: z.array(z.object({ id: idSchema, name: z.string().max(100) })).max(100),
});
export type MemoCompletion = CompletionResult;
