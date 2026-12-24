/** #2194 店舗の担当者への通知の API の入出力。種類と既定は shared/domain/alerts.ts */
import { z } from "zod";
import { ALERT_EVENTS, type AlertEvent, type AlertGroup } from "../domain/alerts";
import { idSchema, pageInput, queryBoolean, queryList, textSchema, type Page } from "./common";

/** `GET /v1/business/stores/:storeId/alert-settings`（booking_settings:write） */
export type AlertSettings = {
	/** メールの送信がまだお試しか。true の間は、実際には届かない */
	isPractice: boolean;
	rules: readonly AlertRuleSetting[];
	recipients: readonly AlertRecipient[];
	/** 毎朝の予約一覧の、設定が無いときの時刻（開店の 3 時間前）。0:00 からの分 */
	defaultDailyMinute: number;
	/** 必ず送る通知のうち、受け取る宛先が無いもの */
	unreachable: readonly AlertEvent[];
};
export type AlertRuleSetting = {
	event: AlertEvent;
	group: AlertGroup;
	/** always は停止できない */
	isFixed: boolean;
	sendsEmail: boolean;
	sendAtMinute: number | null;
	isTimed: boolean;
};
export type AlertRecipient = {
	id: string;
	email: string;
	/** メンバーのログイン用のメール。確認は済んでいる */
	memberName: string | null;
	/** 空はすべて */
	events: readonly AlertEvent[];
	isVerified: boolean;
	isStopped: boolean;
	/** 会社全体の宛先。店舗の画面では変更できない */
	isCompanyWide: boolean;
};
const storeEvent = z.enum(ALERT_EVENTS);
/** `PUT .../alert-settings/rules/:event` */
export const alertRuleInput = z.object({
	sendsEmail: z.boolean(),
	sendAtMinute: z.number().int().min(0).max(1439).nullable().default(null),
});
export const alertEventParam = z.object({ event: storeEvent });
const events = z
	.array(storeEvent)
	.max(ALERT_EVENTS.length)
	.transform((list) => [...new Set(list)]);
/** `POST .../alert-settings/recipients` */
export const alertRecipientInput = z.object({
	email: z.string().trim().toLowerCase().email().max(254),
	events: events.default([]),
});
/** `PUT .../alert-settings/recipients/:id` */
export const alertRecipientEventsInput = z.object({ events });
/** `POST .../alert-settings/recipients/:id/code` */
export const alertRecipientCodeInput = z.object({
	code: z
		.string()
		.trim()
		.regex(/^\d{6}$/),
});
/** mockCode はお試しのときだけ。本番のメールがつながると null */
export type AlertRecipientResult = { recipient: AlertRecipient; mockCode: string | null };

/** `GET /v1/business/me/alerts` */
export const alertListInput = pageInput.extend({
	storeId: idSchema.optional(),
	isUnread: queryBoolean.optional(),
	event: queryList(ALERT_EVENTS).optional(),
});
export type AlertItem = {
	id: string;
	event: AlertEvent;
	organizationId: string;
	organizationName: string;
	storeId: string | null;
	storeName: string | null;
	title: string;
	body: string;
	/** 選択したときに開く画面 */
	path: string;
	createdAt: string;
	isRead: boolean;
};
export type AlertList = Page<AlertItem> & { unreadCount: number };
/** `POST /v1/business/me/alerts/read`。ids を省くと、すべて既読 */
export const readAlertsInput = z.object({ ids: z.array(idSchema).min(1).max(200).optional() });

// ---- 問い合わせ ----

export type SupportThread = {
	id: string;
	/** 電話でも伝えられる番号（S-7K2M9Q） */
	code: string;
	organizationId: string;
	organizationName: string;
	storeName: string | null;
	subject: string;
	/** open: 当社の返信待ち / waiting: 店舗の返信待ち / closed: 完了 */
	status: "open" | "waiting" | "closed";
	createdByName: string | null;
	createdAt: string;
	lastMessageAt: string;
};
export type SupportMessage = {
	id: string;
	authorKind: "member" | "operator" | "system";
	authorName: string | null;
	body: string;
	createdAt: string;
};
export type SupportThreadDetail = SupportThread & {
	/** 運営の画面のみ */
	screen: string | null;
	appVersion: string | null;
	messages: readonly SupportMessage[];
};
/** `POST /v1/business/me/support-threads` */
export const createSupportThreadInput = z.object({
	id: idSchema,
	organizationId: idSchema,
	storeId: idSchema.nullish(),
	subject: textSchema(200),
	body: textSchema(5000),
	screen: z.string().trim().max(200).nullish(),
	appVersion: z.string().trim().max(100).nullish(),
});
export type CreateSupportThreadInput = z.input<typeof createSupportThreadInput>;
/** `POST .../support-threads/:id/messages`。店舗と運営で同じ */
export const supportMessageInput = z.object({ id: idSchema, body: textSchema(5000) });
/** `GET /v1/admin/support-threads` */
export const supportListInput = pageInput.extend({ status: z.enum(["open", "waiting", "closed"]).default("open") });
/** 運営の画面: 問い合わせた会社の、オーナーと移譲の候補 */
export type SupportOrganization = {
	id: string;
	name: string;
	status: string;
	members: readonly {
		id: string;
		name: string;
		isOwner: boolean;
		status: string;
		lastActiveAt: string | null;
	}[];
	/** 自分が、オーナーの変更を申請・承認できる担当者か */
	canRecover: boolean;
	/** オーナーの変更の手続き。2 人の運営が確認してから 7 日後に成立する */
	recovery: { transferId: string; toName: string; requestedByMe: boolean; effectiveAt: string | null } | null;
};
export const OWNER_RECOVERY_BASES = ["registry", "opening_notice", "license", "other_document"] as const;
/** `POST /v1/admin/organizations/:organizationId/owner-recovery` */
export const ownerRecoveryInput = z.object({
	toMemberId: idSchema,
	/** 店舗の電話で本人と話したうえで、照合した書類 */
	basis: z.enum(OWNER_RECOVERY_BASES),
});
