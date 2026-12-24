/**
 * #2194 店舗向けサイトの申込みフォーム（ログイン不要）と、運営がそれに対応する画面。
 */
import { z } from "zod";
import { toPhoneE164 } from "../domain/guestBooking";
import { idSchema, optionalTextSchema, pageInput, textSchema } from "./common";

/** 同意を得た文の版。`/privacy` の「申込み」の節を変えたら、この日付も変える */
export const LEAD_PRIVACY_VERSION = "2026-12-24";
/** 受付からこの日数で、店舗名・氏名・連絡先・内容を削除する（`/privacy` に同じ期間を書いている） */
export const LEAD_RETENTION_DAYS = 365;

export const LEAD_STATUSES = ["new", "in_progress", "won", "lost", "spam"] as const;
export type LeadStatus = (typeof LEAD_STATUSES)[number];
export const UTM_KEYS = ["source", "medium", "campaign", "term", "content"] as const;

const phoneSchema = z
	.string()
	.trim()
	.max(30)
	.nullish()
	.transform((value, context) => {
		if (!value) return null;
		const phone = toPhoneE164("JP", value);
		if (!phone) context.addIssue({ code: "custom", message: "invalid_phone" });
		return phone;
	});

/** `POST /v1/business/leads` */
export const createLeadInput = z.object({
	/** フォームを開いたときに画面が作る。送信し直しても 1 件になる */
	id: idSchema,
	storeName: textSchema(100),
	contactName: textSchema(50),
	email: z.string().trim().max(254).email(),
	/** 国内の番号はハイフンの有無を問わない。海外の番号は + から始める */
	phone: phoneSchema,
	message: optionalTextSchema(1000),
	hasConsented: z.literal(true),
	privacyVersion: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
	landingPath: optionalTextSchema(200),
	/** 相手のサイトの名前だけ。URL には検索語や個人の情報が入りうる */
	referrerHost: optionalTextSchema(200),
	utm: z.record(z.enum(UTM_KEYS), z.string().trim().max(100)).default({}),
	/** 人には見えない欄。値があれば自動投稿とみなす */
	website: z.string().max(500).default(""),
	/** フォームを開いてから送信するまでの時間 */
	elapsedMs: z.number().int().min(0).max(604_800_000),
});
export type CreateLeadInput = z.input<typeof createLeadInput>;
/** 登録の有無や内容は返さない（他人のメールアドレスで調べられないように） */
export type LeadAccepted = { accepted: true };

/** `GET /v1/admin/leads` */
export const leadListInput = pageInput.extend({ status: z.enum(["open", "closed", "spam"]).default("open") });
export type LeadView = {
	id: string;
	status: LeadStatus;
	/** 保存期間が過ぎて削除したものは null */
	storeName: string | null;
	contactName: string | null;
	email: string | null;
	phone: string | null;
	message: string | null;
	operatorNote: string | null;
	landingPath: string | null;
	referrerHost: string | null;
	utm: Partial<Record<(typeof UTM_KEYS)[number], string>>;
	receivedAtMs: number;
	firstRepliedAtMs: number | null;
	purgeAfterMs: number | null;
};

/** `PATCH /v1/admin/leads/:id` */
export const updateLeadInput = z
	.object({
		status: z.enum(LEAD_STATUSES).optional(),
		operatorNote: optionalTextSchema(4000).optional(),
		/** 担当者が返信した。最初の 1 回だけ時刻を記録する */
		hasReplied: z.literal(true).optional(),
	})
	.refine((input) => Object.values(input).some((value) => value !== undefined), "empty");
export type UpdateLeadInput = z.input<typeof updateLeadInput>;
