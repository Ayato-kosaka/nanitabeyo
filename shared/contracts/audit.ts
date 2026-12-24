/**
 * #2194 操作の履歴の口（`/v1/business/.../audit-logs`）の入出力と、履歴 1 行の読み方。
 *
 * 【設計】`action` は «対象.したこと» で残る（`member.suspended`）。画面と書き出しの両方で同じ文にするため、
 * 言い方をここに 1 つだけ置く。新しい操作に言い方を足し忘れても «対象» と «したこと» から文を作る。
 */
import { z } from "zod";
import type { BusinessRole } from "../domain/permissions";
import { dateSchema, pageInput, textSchema } from "./common";

export const AUDIT_ACTOR_KINDS = ["member", "staff", "ai", "api_key", "operator", "system"] as const;
export type AuditActorKind = (typeof AUDIT_ACTOR_KINDS)[number];

/** 絞り込みの大きな分け方 → action の頭。どれにも入らないものは «すべて» で見る */
export const AUDIT_CATEGORIES = {
	people: ["member", "invitation", "role", "staff", "owner_transfer"],
	security: [
		"device",
		"session",
		"second_factor",
		"security",
		"step_up",
		"permission",
		"api_key",
		"ai_connection",
		"sso",
	],
	store: [
		"organization",
		"store",
		"store_group",
		"settings",
		"booking_settings",
		"table",
		"area",
		"floor",
		"hours",
		"message_template",
		"integration",
	],
	menu: ["menu", "menu_item", "course", "photo", "video", "news", "coupon", "ad", "campaign"],
	money: [
		"payment",
		"refund",
		"payment_policy",
		"payout",
		"payout_account",
		"billing",
		"invoice",
		"agreement",
		"subscription",
	],
	data: ["guest", "export", "import", "audit"],
} as const satisfies Record<string, readonly string[]>;
export type AuditCategory = keyof typeof AUDIT_CATEGORIES;
const categories = Object.keys(AUDIT_CATEGORIES) as [AuditCategory, ...AuditCategory[]];

const filter = {
	/** 店の暦の日。両方の日を含む */
	from: dateSchema.optional(),
	to: dateSchema.optional(),
	category: z.enum(categories).optional(),
	actorKind: z.enum(AUDIT_ACTOR_KINDS).optional(),
	/** 事業者の口だけで使う（店の口では、いつもその店） */
	storeId: z.string().uuid().optional(),
	/** 権限が無くて断られた操作だけ */
	onlyDenied: z.union([z.boolean(), z.enum(["true", "false"]).transform((value) => value === "true")]).optional(),
};
/** `GET /v1/business/organizations/:organizationId/audit-logs`・`GET /v1/business/stores/:storeId/audit-logs` */
export const listAuditLogsInput = pageInput.extend(filter);
export type AuditLogFilter = { [K in keyof typeof filter]?: z.output<(typeof filter)[K]> };

export type AuditLogEntry = {
	id: string;
	at: string;
	actorKind: AuditActorKind;
	/** 人の名前・端末の名前。自動の処理は null */
	actorName: string | null;
	/** 共用端末から押したとき */
	deviceName: string | null;
	/** その場で許した店長 */
	approvedBy: string | null;
	action: string;
	/** ok のほかは «断られた» «失敗した»。どちらも、何も変わっていない */
	result: "ok" | "denied" | "failed";
	targetName: string | null;
	storeId: string | null;
	storeName: string | null;
	/** 変わったこと。項目名・役割・状態・数だけ（客の情報と秘密の値は入っていない） */
	detail: Readonly<Record<string, unknown>>;
};

/** `POST .../audit-logs/export`。書き出したこと自体も履歴に残る */
export const exportAuditLogsInput = z.object({ ...filter, from: dateSchema, to: dateSchema, reason: textSchema(200) });
export type ExportAuditLogsInput = z.input<typeof exportAuditLogsInput>;
export const MAX_AUDIT_EXPORT_ROWS = 20_000;
/** 表計算で文字化けしないよう、csv の先頭には印（BOM）が付いている */
export type AuditExport = { fileName: string; csv: string; rowCount: number };

// ---- 読み方 ----

/** 決まった言い方のある操作 */
const SENTENCES: Readonly<Record<string, string>> = {
	"organization.created": "会社を登録しました",
	"organization.updated": "会社の情報を変えました",
	"organization.left": "会社から抜けました",
	"store.created": "店を足しました",
	"store.pin_policy_changed": "共用端末の番号の決まりを変えました",
	"store_group.created": "店のまとまりを作りました",
	"store_group.updated": "店のまとまりを変えました",
	"store_group.deleted": "店のまとまりを消しました",
	"invitation.created": "人を招きました",
	"invitation.resent": "招待を送り直しました",
	"invitation.revoked": "招待を取り消しました",
	"invitation.accepted": "招待を受けました",
	"member.updated": "メンバーの名前を変えました",
	"member.role_changed": "メンバーの役割を変えました",
	"member.suspended": "メンバーを止めました",
	"member.resumed": "メンバーを戻しました",
	"member.removed": "メンバーを外しました",
	"member.second_factor_reset": "メンバーの二段階の確認を外しました",
	"role.permissions_changed": "役割でできることを変えました",
	"security.updated": "会社の安全の決まりを変えました",
	"session.revoked": "ログインを切りました",
	"session.all_revoked": "すべての端末のログインを切りました",
	"second_factor.enrolled": "二段階の確認を設定しました",
	"second_factor.recovery_codes_renewed": "復旧コードを作り直しました",
	"device.code_issued": "共用端末の登録コードを出しました",
	"device.registered": "共用端末を登録しました",
	"device.updated": "共用端末の設定を変えました",
	"device.revoked": "共用端末を切り離しました",
	"staff.created": "スタッフを足しました",
	"staff.updated": "スタッフの情報を変えました",
	"staff.pin_changed": "スタッフの番号を決め直しました",
	"staff.left": "スタッフを辞めた人にしました",
	"staff.returned": "スタッフを戻しました",
	"staff.reordered": "スタッフの並びを変えました",
	"step_up.approved": "店長が 1 回だけ許しました",
	"permission.denied": "権限が無いので断りました",
	"audit.exported": "操作の履歴を書き出しました",
};
const NOUNS: Readonly<Record<string, string>> = {
	organization: "会社の情報",
	store: "店の情報",
	store_group: "店のまとまり",
	member: "メンバー",
	invitation: "招待",
	role: "役割",
	staff: "スタッフ",
	device: "共用端末",
	settings: "設定",
	booking_settings: "受付の規則",
	table: "卓",
	area: "エリア",
	floor: "フロア",
	hours: "営業時間",
	message_template: "お客様への文面",
	integration: "外部との連携",
	api_key: "連携の鍵",
	ai_connection: "AI の接続",
	menu: "メニュー",
	menu_item: "品",
	course: "コース",
	photo: "写真",
	video: "動画",
	news: "お知らせ",
	coupon: "クーポン",
	ad: "投稿の募集",
	campaign: "投稿の募集",
	payment: "支払い",
	refund: "返金",
	payment_policy: "決済の規則",
	payout: "入金",
	payout_account: "受取口座",
	billing: "契約",
	subscription: "契約",
	invoice: "請求書",
	agreement: "規約",
	guest: "顧客",
	export: "書き出し",
	import: "取り込み",
};
const VERBS: Readonly<Record<string, string>> = {
	created: "を作りました",
	updated: "を変えました",
	changed: "を変えました",
	saved: "を保存しました",
	deleted: "を消しました",
	removed: "を外しました",
	published: "を公開しました",
	unpublished: "の公開をやめました",
	paused: "を止めました",
	resumed: "を再開しました",
	revoked: "を取り消しました",
	restored: "を元に戻しました",
	connected: "をつなぎました",
	disconnected: "を切り離しました",
	exported: "を書き出しました",
	erased: "の情報を消しました",
	merged: "をまとめました",
	signed: "に同意しました",
	refunded: "を返しました",
	charged: "を請求しました",
	applied: "を反映しました",
	reverted: "を元に戻しました",
	submitted: "を申請しました",
	verified: "を確かめました",
};
/** «何をしたか» の 1 文 */
export function auditSentence(action: string): string {
	const known = SENTENCES[action];
	if (known) return known;
	const [target = "", done = ""] = action.split(".");
	// «price_changed» のように項目名が付いていても、最後の語で読む
	const verb = VERBS[done] ?? VERBS[done.split("_").at(-1) ?? ""] ?? "を操作しました";
	return `${NOUNS[target] ?? "設定"}${verb}`;
}

const REASONS: Readonly<Record<string, string>> = {
	left: "辞めた",
	moved: "異動した",
	suspicious: "おかしな動きがあった",
	mistake: "間違えて入れた",
	lost: "なくした",
	replaced: "入れ替えた",
	broken: "壊れた",
	other: "その他",
};
const ROLE_NAMES: Readonly<Record<BusinessRole, string>> = {
	owner: "オーナー",
	admin: "本部",
	manager: "店長",
	staff: "スタッフ",
	viewer: "閲覧だけ",
};
const roleName = (value: unknown) => ROLE_NAMES[value as BusinessRole] ?? String(value);
const roleNames = (value: unknown) => (Array.isArray(value) ? value.map(roleName).join("・") : roleName(value));

/** 1 文の下に添える «どう変わったか・なぜ»。書けることが無ければ空 */
export function auditNotes(entry: Pick<AuditLogEntry, "detail">): string[] {
	const { detail } = entry;
	const notes: string[] = [];
	if (detail.rolesBefore !== undefined && detail.rolesAfter !== undefined) {
		notes.push(`${roleNames(detail.rolesBefore)} → ${roleNames(detail.rolesAfter)}`);
	} else if (detail.role !== undefined) {
		notes.push(roleName(detail.role));
	} else if (detail.roles !== undefined) {
		notes.push(roleNames(detail.roles));
	}
	if (typeof detail.addedCount === "number" && detail.addedCount > 0)
		notes.push(`できることを ${detail.addedCount} つ足した`);
	if (typeof detail.removedCount === "number" && detail.removedCount > 0) {
		notes.push(`できることを ${detail.removedCount} つ外した`);
	}
	if (typeof detail.rowCount === "number") notes.push(`${detail.rowCount} 件`);
	if (detail.isOtherEmail === true) notes.push("招待とは別のメールで参加");
	if (typeof detail.reason === "string") notes.push(`理由: ${REASONS[detail.reason] ?? detail.reason}`);
	return notes;
}
