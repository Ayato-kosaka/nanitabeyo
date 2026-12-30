/**
 * #2194 客への連絡の API（`/v1/business/stores/:storeId/messages`）の入出力。
 * 文の種類・既定の文・差し込みは shared/domain/messaging が正。画面の見本もそこの関数で作る。
 */
import { z } from "zod";
import {
	MESSAGE_CHANNELS,
	MESSAGE_KINDS,
	MESSAGE_LANGUAGES,
	type MessageChannel,
	type MessageKind,
	type MessageLanguage,
	isTextable,
	type TextProblem,
} from "../domain/messaging";
import { ledgerCommandSchema } from "./ledger";
import { idSchema, optionalTextSchema, pageInput, queryList, textSchema, type Page } from "./common";

/** 電話番号の書式は、予約の登録と同じ定義を使う */
const reservationDetails = ledgerCommandSchema.options[1].shape.changes.shape;

export const templateKeyInput = z.object({
	kind: z.enum(MESSAGE_KINDS),
	channel: z.enum(MESSAGE_CHANNELS),
	language: z.enum(MESSAGE_LANGUAGES),
});
export type TemplateKey = z.output<typeof templateKeyInput>;

/** 店が直した文。直していない種類・言語は入っていない（既定の文は画面が defaultText で出す） */
export type CustomTemplate = TemplateKey & { subject: string | null; body: string; updatedMs: number };

/** `GET .../messages/templates` */
export type MessageSettings = {
	templates: readonly CustomTemplate[];
	/** 前日の確認を送るか。ほかの知らせは止められない（来ると思っている客・来てしまう客を作らないため） */
	remindEnabled: boolean;
	/** 来店の何時間前に «お待ちしています» を送るか */
	remindHoursBefore: number;
	/** 客が返信したときに届く先。空なら返信できないことを文に書く */
	replyToEmail: string | null;
	/** 文に入る店の名前・電話・住所。見本を本物に近づけるため */
	store: { name: string; phone: string | null; address: string | null };
	/** 実際に送信する経路が 1 つも無い。画面に「お試し中」と表示する */
	isPractice: boolean;
	/** 実際には送信しない経路。メールだけ、SMS だけを契約した環境では、契約の無い経路だけが入る */
	practiceChannels: readonly MessageChannel[];
	/** 実際の通知と同じ長さの、確認ページの見本の URL。SMS の文字数と通数の計算に使う */
	sampleUrl: string | null;
};

/** `PUT .../messages/templates/:kind/:channel/:language`。DELETE で既定の文へ戻す */
export const saveTemplateInput = z.object({
	subject: optionalTextSchema(200),
	body: z.string().trim().min(1).max(4000),
});
export type SaveTemplateInput = z.output<typeof saveTemplateInput>;
/** 文を断ったときの details（code は MESSAGE_TEXT_INVALID） */
export type TemplateProblems = { problems: readonly TextProblem[] };

/** `PATCH .../messages/settings` */
export const messageSettingsInput = z
	.object({
		remindEnabled: z.boolean(),
		remindHoursBefore: z.number().int().min(1).max(168),
		replyToEmail: z
			.union([z.string().trim().toLowerCase().email().max(254), z.literal("")])
			.nullable()
			.transform((value) => value || null),
	})
	.partial();
export type MessageSettingsInput = z.output<typeof messageSettingsInput>;

const emailSchema = z.string().trim().toLowerCase().email().max(254);
/** SMS の宛先。国内の携帯電話だけ（shared/domain/messaging の isTextable と同じ条件） */
const mobileSchema = z.string().refine((value) => isTextable(value), "not_textable");

/**
 * `POST .../messages/test`。見本の予約の内容で 1 通送る。
 * to を省くと、メールは操作した人のログイン用のアドレスへ送る。SMS は to が必須。
 */
export const testMessageInput = templateKeyInput
	.pick({ kind: true, language: true })
	.extend({
		channel: z.enum(MESSAGE_CHANNELS).default("email"),
		to: z.string().trim().max(254).optional(),
		subject: optionalTextSchema(200),
		body: z.string().trim().min(1).max(4000),
	})
	.transform((input, ctx) => {
		if (input.to === undefined && input.channel === "email") return { ...input, to: null };
		const to = (input.channel === "email" ? emailSchema : mobileSchema).safeParse(input.to ?? "");
		if (to.success) return { ...input, to: to.data };
		ctx.addIssue({ code: "custom", path: ["to"], message: "address_invalid" });
		return z.NEVER;
	});
export type TestMessageInput = z.output<typeof testMessageInput>;
export type TestMessageResult = {
	to: string;
	/** 実際には送信していない（経路の契約が無い・開発環境で許可していない宛先） */
	isPractice: boolean;
};

/**
 * queued: 送信待ち / sent: 送信済み（到達は未確認） / delivered: 到達 / bounced: 不達 /
 * complained: 到達後、迷惑メールとして報告された / failed: 送信できなかった / skipped: 送信しなかった
 */
export const MESSAGE_STATUSES = ["queued", "sent", "delivered", "bounced", "complained", "failed", "skipped"] as const;
export type MessageStatus = (typeof MESSAGE_STATUSES)[number];
/** 送れなかった・送らなかった理由 */
export const MESSAGE_ERRORS = [
	"no_contact",
	"address_invalid",
	"address_unknown",
	"blocked_by_guest",
	/** 圏外・電源が入っていないなど、一定の時間内に受信されなかった */
	"unreachable",
	"provider_down",
	"provider_refused",
	/** 送信サービスの応答が無く、送信されたかどうかを確認できない（二重の送信を避けるため、再度の送信をしていない） */
	"result_unknown",
	/** 送る前に、予約の時刻が過ぎた・取り消された */
	"too_late",
] as const;
export type MessageError = (typeof MESSAGE_ERRORS)[number];

export type MessageRecord = {
	id: string;
	kind: MessageKind;
	channel: MessageChannel;
	language: MessageLanguage;
	/** «…1234» «h***@example.com» */
	recipient: string | null;
	status: MessageStatus;
	error: MessageError | null;
	subject: string | null;
	/** 送った文の写し。リンクの合言葉は伏せてある。見る権限が無ければ null */
	body: string | null;
	createdMs: number;
	sentMs: number | null;
	/** 到達・不達・苦情の日時。送信サービスから結果が届くまでは null */
	resultMs: number | null;
	/** SMS の通数。メールと、送信前は null */
	segments: number | null;
	/** 実際には送信していない（練習用の送信） */
	isPractice: boolean;
	reservation: { id: string; code: string; guestName: string | null; startMs: number; serviceDate: string } | null;
};
/** 予約の詳細と一覧に出す、通知 1 通の種類・日時・結果。送信した文は `GET .../messages` で読む */
export type MessageSummary = Pick<
	MessageRecord,
	"id" | "kind" | "channel" | "recipient" | "status" | "error" | "createdMs" | "sentMs" | "resultMs" | "isPractice"
>;
/** `GET .../messages`。reservationId を付けると、その予約の分だけ */
export const messageListInput = pageInput.extend({
	reservationId: idSchema.optional(),
	status: queryList(MESSAGE_STATUSES).optional(),
});
export type MessageListInput = z.output<typeof messageListInput>;
export type MessageList = Page<MessageRecord>;

/**
 * `POST .../messages/send`。現在の予約の内容で、もう一度送信する。
 * 何を送るかは予約の状態で決まる（確定・受付・取消・お断り）。kind は、来店前の確認を送るときだけ付ける。
 * contact を付けると、予約と顧客の情報の連絡先を更新してから送る（不達の宛先を修正して再送信する場合）。
 */
export const sendMessageInput = z.object({
	reservationId: idSchema,
	kind: z.literal("reminder").optional(),
	/** 修正する項目だけを送る。null は «連絡先なし» への変更 */
	contact: z
		.object({ email: emailSchema.nullable(), phoneE164: reservationDetails.guestPhoneE164 })
		.partial()
		.optional(),
	/** 送信方法の指定。省くと、メールアドレスがあればメール、無ければ SMS */
	channel: z.enum(MESSAGE_CHANNELS).optional(),
	/** 画面が作る。二度押しで 2 通送らない */
	requestId: idSchema,
});
export type SendMessageInput = z.output<typeof sendMessageInput>;

/**
 * `GET /v1/business/practice/messages`（運営だけ）。«送ったつもり» の箱の中身。宛先と合言葉も丸ごと入る。
 * API の 1 台の中にだけあり、立て直すと消える
 */
export type PracticeMessage = {
	id: string;
	storeId: string;
	channel: MessageChannel;
	to: string;
	replyTo: string | null;
	subject: string | null;
	body: string;
	sentMs: number;
};

// ---- お知らせの一斉送信（下書きと送信先の人数まで。まだ送らない） ----

/** 送信先の選び方。tag のときだけ、顧客のタグを 1 つ選ぶ。ほかは顧客の一覧の絞り込みと同じ基準 */
export const BROADCAST_AUDIENCES = ["all", "regular", "lapsed", "birthday", "tag"] as const;
const audienceShape = { audience: z.enum(BROADCAST_AUDIENCES), tag: optionalTextSchema(30) };
const hasTagIfNeeded = ({ audience, tag }: { audience: string; tag: string | null }) =>
	(audience === "tag") === (tag !== null);
/** `GET .../messages/broadcasts/audience` */
export const broadcastAudienceInput = z.object(audienceShape).refine(hasTagIfNeeded, "tag_mismatch");
export type BroadcastAudience = z.output<typeof broadcastAudienceInput>;
/** 1 人をどれか 1 つに数える。reachable 以外を足すと、送らない人数になる */
export type BroadcastCount = {
	/** 条件に合う人数 */
	matched: number;
	/** 送る通数 */
	reachable: number;
	/** 同じメールアドレスの人。1 通にまとめる */
	sameEmail: number;
	noConsent: number;
	/** 同意したあとで配信を停止した人 */
	stopped: number;
	noEmail: number;
	/** 店が受付を停止している人 */
	blocked: number;
};

/** `PUT .../messages/broadcasts/:broadcastId`。ID は画面が決める。DELETE で消す */
export const saveBroadcastInput = z
	.object({ ...audienceShape, subject: textSchema(200), body: textSchema(4000) })
	.refine(hasTagIfNeeded, "tag_mismatch");
export type SaveBroadcastInput = z.output<typeof saveBroadcastInput>;
export type BroadcastDraft = SaveBroadcastInput & { id: string; savedMs: number };
/** `GET .../messages/broadcasts` */
export type BroadcastList = {
	items: readonly BroadcastDraft[];
	/** 顧客に付いているタグ。送信先の選択肢 */
	tags: readonly string[];
	/** 本文の後に必ず付く文 */
	footer: string;
	/** 送るまでに店が登録するもの */
	missing: readonly ("address" | "contact")[];
	/** 会社に店舗が 2 つ以上あり、この店に予約の記録がある人だけが対象になる */
	isStoreOnly: boolean;
	/** 送信を始められるか。送信の仕組みが整うまで false */
	isSendable: boolean;
};
