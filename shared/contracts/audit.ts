/**
 * #2194 操作履歴の API（`/v1/business/.../audit-logs`）の入出力と、履歴 1 行の読み方。
 *
 * 【設計】`action` は 「対象.動詞」 で残る（`member.suspended`）。画面と書き出しの両方で同じ文にするため、
 * 文をここに 1 つだけ置く。新しい操作の文を登録し忘れても、対象と動詞から文を作る。
 */
import { z } from "zod";
import type { StockState } from "../domain/menu";
import type { BusinessRole } from "../domain/permissions";
import { dateSchema, pageInput, textSchema } from "./common";
import { CLOSING_GRACE_DAYS } from "./company";

export const AUDIT_ACTOR_KINDS = ["member", "staff", "ai", "api_key", "operator", "system"] as const;
export type AuditActorKind = (typeof AUDIT_ACTOR_KINDS)[number];

/** 絞り込みの大きな分け方 → action の頭。どれにも入らないものは 「すべて」 で見る */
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
		"support",
	],
	menu: ["menu_item", "menu_section", "course", "photo", "video", "news", "coupon", "ad", "campaign"],
	money: [
		"payment",
		"refund",
		"payment_policy",
		"payout",
		"payout_account",
		"payment_account",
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
	/** 事業者の API だけで使う（店の API では、いつもその店） */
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
	/** ok のほかは 権限なし（denied）と失敗（failed）。どちらも、何も変わっていない */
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
/** 表計算で文字化けしないよう、csv の先頭には BOMが付いている */
export type AuditExport = { fileName: string; csv: string; rowCount: number };

// ---- 読み方 ----

/** 決まった言い方のある操作 */
const SENTENCES: Readonly<Record<string, string>> = {
	"organization.created": "会社を登録しました",
	"organization.updated": "会社の情報を変更しました",
	"organization.left": "会社から退会しました",
	"organization.guest_retention_changed": "お客様の情報の保存期間を変更しました",
	"organization.closed": "解約の手続きをしました",
	"organization.restored": "解約を取り消し、利用を再開しました",
	"organization.purged": `解約から${CLOSING_GRACE_DAYS}日が過ぎたため、お客様の情報を削除しました`,
	"owner_transfer.requested": "オーナーの移譲を申請しました",
	"owner_transfer.accepted": "オーナーの移譲を承諾しました",
	"owner_transfer.completed": "オーナーの移譲が成立しました",
	"owner_transfer.cancelled": "オーナーの移譲を取り消しました",
	"agreement.signed": "規約に同意しました",
	"billing.contract_started": "なに食べよ運営が、利用料の契約を登録しました",
	"billing.contract_changed": "なに食べよ運営が、利用料の契約を変更しました",
	"billing.adjusted": "なに食べよ運営が、次回の請求額を調整しました",
	"billing.visit_approved": "なに食べよ運営が、保留中の来店を還元の対象にしました",
	"billing.visit_declined": "なに食べよ運営が、保留中の来店を還元の対象外にしました",
	"billing.payment_failed": "利用料のお支払いを完了できませんでした",
	"billing.overdue": "利用料のお支払い期限を過ぎました",
	"billing.card_changed": "利用料のお支払いに使うカードを変更しました",
	"billing.contact_changed": "請求書の宛名を変更しました",
	"payment.refund_requested": "お客様への返金を受け付けました",
	"payment_policy.published": "決済とキャンセル規定の規則を公開しました",
	"payment_policy.stopped": "決済とキャンセル規定の規則を停止しました",
	"payment_policy.reordered": "決済とキャンセル規定の規則の優先順位を変更しました",
	"payment_account.opened": "売上の受取口座の登録を開始しました",
	"payment_account.payout_schedule_changed": "売上の入金の頻度を変更しました",
	"payment_account.stores_changed": "受取口座を使用する店舗を変更しました",
	"export.created": "会社のデータを一括でダウンロードしました",
	"guest.exported": "お客様の情報をダウンロードしました",
	"message_template.test_sent": "通知文のテスト送信をしました",
	"message_template.broadcast_saved": "一斉送信の下書きを保存しました",
	"message_template.broadcast_deleted": "一斉送信の下書きを削除しました",
	"guest.erased": "お客様の個人情報を削除しました",
	"guest.erase_requested": "お客様から個人情報の削除の依頼を受け付けました",
	"guest.erase_withdrawn": "お客様からの削除の依頼を取り下げました",
	"guest.retention_erased": "保存期間を過ぎたお客様の個人情報を自動で削除しました",
	"guest.marketing_granted": "お客様のお知らせの配信を「受け取る」に変更しました",
	"guest.marketing_revoked": "お客様のお知らせの配信を「停止」に変更しました",
	"report.exported": "店舗のデータをダウンロードしました",
	"support.view_shared": "なに食べよ運営への画面の共有を開始しました",
	"support.view_unshared": "なに食べよ運営への画面の共有を終了しました",
	"support.viewed": "なに食べよ運営が、共有中の画面を確認しました",
	"content.unpublished": "なに食べよ運営が、公開中の内容の掲載を停止しました",
	"content.stop_lifted": "なに食べよ運営が、掲載の停止を解除しました",
	"import.started": "ファイルからの取り込みを始めました",
	"import.finished": "ファイルからの取り込みが完了しました",
	"import.revert_started": "取り込みの取り消しを始めました",
	"import.reverted": "取り込みを取り消しました",
	"sso.saved": "会社のアカウントでのログイン（SSO）を設定しました",
	"support.closed": "お問い合わせを完了にしました",
	"store.created": "店舗を追加しました",
	"store.copied": "別の店舗から設定をコピーしました",
	"store.alert_rule_changed": "通知の設定を変更しました",
	"store.alert_contact_added": "通知の宛先を追加しました",
	"store.alert_contact_verified": "通知の宛先を確認しました",
	"store.alert_contact_changed": "通知の宛先が受け取る種類を変更しました",
	"store.alert_contact_removed": "通知の宛先を削除しました",
	"store.pin_policy_changed": "共用端末の暗証番号の設定を変更しました",
	"store.lunch_menu_paused": "ランチのメニューの提供を停止しました",
	"store.lunch_menu_resumed": "ランチのメニューの提供を再開しました",
	"store.dinner_menu_paused": "ディナーのメニューの提供を停止しました",
	"store.dinner_menu_resumed": "ディナーのメニューの提供を再開しました",
	"settings.voice_changed": "電話の受け答えの設定を変更しました",
	"store_group.created": "店舗グループを作成しました",
	"store_group.updated": "店舗グループを変更しました",
	"store_group.deleted": "店舗グループを削除しました",
	"invitation.created": "メンバーを招待しました",
	"invitation.resent": "招待リンクを作り直しました",
	"invitation.revoked": "招待を取り消しました",
	"invitation.accepted": "招待を承諾しました",
	"member.updated": "メンバーの名前を変更しました",
	"member.role_changed": "メンバーの役割を変更しました",
	"member.suspended": "メンバーの利用を停止しました",
	"member.resumed": "メンバーの利用を再開しました",
	"member.removed": "メンバーを会社から削除しました",
	"member.second_factor_reset": "メンバーの二段階認証を解除しました",
	"role.permissions_changed": "役割の権限を変更しました",
	"security.updated": "会社のセキュリティ設定を変更しました",
	"session.revoked": "ほかの端末をログアウトしました",
	"session.all_revoked": "すべての端末でログアウトしました",
	"second_factor.enrolled": "二段階認証を設定しました",
	"second_factor.recovery_codes_renewed": "復旧コードを作り直しました",
	"device.code_issued": "共用端末の登録コードを発行しました",
	"device.registered": "共用端末を登録しました",
	"device.updated": "共用端末の設定を変更しました",
	"device.revoked": "共用端末の登録を解除しました",
	"staff.created": "スタッフを追加しました",
	"staff.updated": "スタッフの情報を変更しました",
	"staff.pin_changed": "スタッフの暗証番号を変更しました",
	"staff.left": "スタッフを退職にしました",
	"staff.returned": "スタッフを復帰しました",
	"staff.reordered": "スタッフの表示順を変更しました",
	"step_up.approved": "店長が操作を 1回承認しました",
	"permission.denied": "権限がなく、実行されませんでした",
	"menu_item.stock_changed": "料理の販売状況を変更しました",
	"menu_item.photo_read": "メニューの写真から料理を読み取りました",
	"menu_item.translated": "メニューを自動で翻訳しました",
	"menu_item.post_linked": "お客様の投稿を料理に関連付けました",
	"menu_item.post_unlinked": "お客様の投稿と料理の関連付けを取り消しました",
	"campaign.submitted": "投稿の募集を審査へ提出しました",
	"campaign.withdrawn": "投稿の募集の審査への提出を取り下げました",
	"campaign.canceled": "投稿の募集を中止しました",
	"campaign.paid": "投稿の募集の費用を支払いました",
	"campaign.ended": "投稿の募集を期限より前に終了しました",
	"campaign.approved": "投稿の募集が審査で承認されました",
	"campaign.rejected": "投稿の募集が審査で差し戻されました",
	"campaign.outcome_removed": "投稿の募集の成果が集計から除外されました",
	"campaign.outcome_restored": "投稿の募集の成果が集計に戻されました",
	"campaign.settled": "投稿の募集の報酬と返金額が確定しました",
	"campaign.adjusted": "投稿の募集の成果を確定後に除外したため、追加で返金しました",
	"booking_memo.transcribed": "予約のメモの録音を文字に変換しました",
	"booking_memo.completed": "予約のメモの読み取りを補完しました",
	"audit.exported": "操作履歴をダウンロードしました",
	"ai_connection.created": "AI サービスとの接続を許可しました",
	"ai_connection.revoked": "AI サービスとの接続を解除しました",
	"guest.contact_viewed": "お客様の連絡先を閲覧しました",
	"guest.notes_viewed": "お客様のアレルギー・メモを閲覧しました",
};
const NOUNS: Readonly<Record<string, string>> = {
	organization: "会社の情報",
	store: "店舗の情報",
	store_group: "店舗グループ",
	member: "メンバー",
	invitation: "招待",
	role: "役割",
	staff: "スタッフ",
	device: "共用端末",
	settings: "設定",
	booking_settings: "受付の設定",
	table: "卓",
	area: "エリア",
	floor: "フロア",
	hours: "営業時間",
	message_template: "お客様への文面",
	integration: "外部との連携",
	api_key: "連携用のキー",
	ai_connection: "AI サービスとの接続",
	menu_item: "料理",
	menu_section: "メニューの見出し",
	course: "コース",
	photo: "写真",
	video: "動画",
	news: "お知らせ",
	coupon: "クーポン",
	ad: "投稿の募集",
	campaign: "投稿の募集",
	payment: "支払い",
	refund: "返金",
	payment_policy: "決済の設定",
	payout: "入金",
	payout_account: "受取口座",
	billing: "契約",
	subscription: "契約",
	invoice: "請求書",
	agreement: "規約",
	guest: "顧客",
	export: "ダウンロード",
	import: "取り込み",
};
const VERBS: Readonly<Record<string, string>> = {
	created: "を作成しました",
	updated: "を変更しました",
	changed: "を変更しました",
	saved: "を保存しました",
	copied: "を複製しました",
	deleted: "を削除しました",
	removed: "を削除しました",
	published: "を公開しました",
	unpublished: "を非公開にしました",
	paused: "を停止しました",
	resumed: "を再開しました",
	revoked: "を取り消しました",
	restored: "を元に戻しました",
	connected: "を接続しました",
	disconnected: "の接続を解除しました",
	exported: "をダウンロードしました",
	erased: "の情報を削除しました",
	merged: "を統合しました",
	signed: "に同意しました",
	refunded: "を実行しました",
	charged: "を請求しました",
	applied: "を反映しました",
	reverted: "を元に戻しました",
	submitted: "を申請しました",
	verified: "を確認しました",
};
/** 何をしたか の 1 文 */
export function auditSentence(action: string): string {
	const known = SENTENCES[action];
	if (known) return known;
	const [target = "", done = ""] = action.split(".");
	// price_changed  のように項目名が付いていても、最後の語で読む
	const verb = VERBS[done] ?? VERBS[done.split("_").at(-1) ?? ""] ?? "を操作しました";
	return `${NOUNS[target] ?? "設定"}${verb}`;
}

const REASONS: Readonly<Record<string, string>> = {
	left: "退職",
	moved: "異動",
	suspicious: "不審な操作があった",
	mistake: "誤って招待した",
	lost: "紛失・盗難",
	replaced: "端末の交換",
	broken: "故障",
	owner_transfer: "オーナーの移譲",
	token_reused: "使用済みの認証情報が再度使用された",
	requested_by_service: "AI サービス側で解除された",
	other: "その他",
};
const ROLE_NAMES: Readonly<Record<BusinessRole, string>> = {
	owner: "オーナー",
	admin: "本部",
	manager: "店長",
	staff: "スタッフ",
	viewer: "閲覧のみ",
};
/** 料理の変更で履歴に残す項目（`PATCH menu-items` の項目名）。まとめて表示する項目には同じ名前を付ける */
const MENU_ITEM_FIELDS: Readonly<Record<string, string>> = {
	sectionId: "見出し",
	name: "料理名",
	description: "説明",
	priceAmount: "価格",
	lunchPriceAmount: "価格",
	takeoutPriceAmount: "価格",
	deliveryPriceAmount: "価格",
	priceIncludesTax: "価格",
	priceNote: "価格",
	isAlcohol: "酒類の区分",
	media: "写真・動画",
	allergenStatus: "アレルギー",
	allergens: "アレルギー",
	mayContain: "アレルギー",
	labels: "表示するラベル",
	isSignature: "看板メニュー",
	listedFrom: "掲載期間",
	listedUntil: "掲載期間",
	servingSlots: "提供の時間帯",
	serveFromMinute: "提供時間",
	serveUntilMinute: "提供時間",
	translations: "翻訳",
	dishCategoryId: "料理の種類",
	options: "サイズ・追加",
};
const STOCK_NAMES: Readonly<Record<StockState, string>> = {
	available: "販売中",
	today: "本日売り切れ",
	until_back: "売り切れ（再開するまで）",
};
const roleName = (value: unknown) => ROLE_NAMES[value as BusinessRole] ?? String(value);
const roleNames = (value: unknown) => (Array.isArray(value) ? value.map(roleName).join("・") : roleName(value));

/** 1 文の下に添える 変更内容と理由。無ければ空 */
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
	if (typeof detail.addedCount === "number" && detail.addedCount > 0) notes.push(`権限を ${detail.addedCount}件追加`);
	if (typeof detail.removedCount === "number" && detail.removedCount > 0) {
		notes.push(`権限を ${detail.removedCount}件削除`);
	}
	if (typeof detail.dishCount === "number" && detail.dishCount > 1) notes.push(`${detail.dishCount}品`);
	if (Array.isArray(detail.fields)) {
		notes.push([...new Set(detail.fields.flatMap((field) => MENU_ITEM_FIELDS[String(field)] ?? []))].join("・"));
	}
	const stock = STOCK_NAMES[detail.state as StockState];
	if (stock) notes.push(stock);
	if (typeof detail.service === "string") notes.push(detail.service);
	if (typeof detail.rowCount === "number") notes.push(`${detail.rowCount}件`);
	if (detail.includesGuests === true) notes.push("お客様の情報を含む");
	if (detail.isOtherEmail === true) notes.push("招待先と違うメールアドレスで参加");
	if (typeof detail.reason === "string") notes.push(`理由: ${REASONS[detail.reason] ?? detail.reason}`);
	return notes;
}
