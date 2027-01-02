/**
 * #2194 店舗の担当者への通知の一覧（正本）。どの出来事を、何で、だれに送るか。
 *
 * 【設計】
 * - 「対応が必要なもの」は受付箱、「読むだけのもの」は通知。同じ出来事を両方の画面に出さない
 *   （予約はすべて受付箱に出るので、ここではメールだけを決める）。
 * - 既定はここだけに置き、DB には店が変えた分だけを残す（`business.alert_rules`）。既定を改めたとき、
 *   設定に触れていない店へそのまま効く。
 * - メールの文面に、お客様の電話番号・メール・フルネーム・アレルギーを書かない。転送されるため。
 */
import { CLOSING_GRACE_DAYS } from "../contracts/company";
import type { InboxKind } from "./ledger/types";

/** always = 停止できない / on = 既定で送る / off = 既定で送らない / none = 送らない種類 */
export type AlertLevel = "always" | "on" | "off" | "none";
export type AlertGroup = "reservation" | "operation" | "account";
type AlertRule = {
	group: AlertGroup;
	/** 通知の一覧（/app/notifications）に出すか */
	screen: boolean;
	email: AlertLevel;
	/** store = 店舗の宛先へ / owners = オーナーへ / person = 本人へ / both = 本人とオーナーへ */
	to: "store" | "owners" | "person" | "both";
	/** 決まった時刻に送る */
	isTimed?: boolean;
};
const rule = (
	group: AlertGroup,
	to: AlertRule["to"],
	screen: boolean,
	email: AlertLevel,
	isTimed = false,
): AlertRule => ({ group, to, screen, email, isTimed });

export const ALERTS = {
	// 予約（画面は受付箱）
	"reservation.new_today": rule("reservation", "store", false, "on"),
	"reservation.new_later": rule("reservation", "store", false, "on"),
	"reservation.request": rule("reservation", "store", false, "always"),
	"reservation.changed": rule("reservation", "store", false, "on"),
	"reservation.overlap": rule("reservation", "store", false, "on"),
	"reservation.daily_list": rule("reservation", "store", false, "on", true),
	// 店舗の運用（画面は受付箱）
	"message.failed": rule("operation", "store", false, "on"),
	"device.offline": rule("operation", "store", false, "always"),
	"payment.attention": rule("operation", "store", false, "always"),
	"voice.call": rule("operation", "store", false, "on"),
	/** グルメサイト・レジと通信できない、予約が一致しない */
	"channel.attention": rule("operation", "store", false, "always"),
	"info.correction": rule("operation", "store", false, "on"),
	// 会社とログイン（通知の一覧にも出す。停止できると、乗っ取りに気づけない）
	"store.review": rule("account", "owners", true, "always"),
	"campaign.reviewed": rule("account", "owners", true, "always"),
	"campaign.settled": rule("account", "owners", true, "always"),
	"member.changed": rule("account", "both", true, "always"),
	"owner_transfer.changed": rule("account", "both", true, "always"),
	"login.new_device": rule("account", "person", true, "always"),
	"login.protection_removed": rule("account", "person", true, "always"),
	"payout.changed": rule("account", "owners", true, "always"),
	"data.exported": rule("account", "owners", true, "always"),
	"organization.changed": rule("account", "owners", true, "always"),
	/** AI サービスが店舗の予約を操作できるようになった */
	"ai.connected": rule("account", "both", true, "always"),
	"support.replied": rule("account", "person", true, "always"),
	/** 運営からのお知らせ。メールは、運営が必要と判断したものだけを個別に積む */
	"service.announced": rule("account", "owners", true, "none"),
} as const satisfies Record<string, AlertRule>;
export type AlertEvent = keyof typeof ALERTS;
export const ALERT_EVENTS = Object.keys(ALERTS) as [AlertEvent, ...AlertEvent[]];
export const isAlertEvent = (value: string): value is AlertEvent => Object.prototype.hasOwnProperty.call(ALERTS, value);
export const ruleOf = (event: AlertEvent): AlertRule => ALERTS[event];
/** 店舗ごとに設定するもの。会社とログインの通知は、宛先もふくめて固定 */
export const STORE_ALERT_EVENTS = ALERT_EVENTS.filter((event) => ALERTS[event].to === "store");

/** 受付箱に入ったものを、どの通知としてメールするか。null は送らない（画面で足りる） */
export const ALERT_OF_INBOX: Readonly<Record<InboxKind, Exclude<AlertEvent, "reservation.new_later"> | null>> = {
	new: "reservation.new_today",
	request: "reservation.request",
	changed: "reservation.changed",
	cancelled: "reservation.changed",
	overlap: "reservation.overlap",
	duplicate: "reservation.overlap",
	delivery_failed: "message.failed",
	web_guard: "device.offline",
	payment: "payment.attention",
	voice: "voice.call",
	correction: "info.correction",
	pos_match: null,
	freeze_confirm: null,
	offline_conflict: null,
	risk: null,
	waitlist: null,
	unattended: null,
	ai_proposal: null,
};

/** 同じ種類でも、中身（payload.code）によって別の通知にするもの。ALERT_OF_INBOX より先に見る */
export const ALERT_OF_INBOX_CODE: Readonly<Partial<Record<string, AlertEvent | null>>> = {
	channel_rejected: "channel.attention",
	channel_unreadable: "channel.attention",
	channel_down: "channel.attention",
	channel_mismatch: "channel.attention",
	pos_webhook_failed: "channel.attention",
	// 店舗が自分で受け付けたもの
	guest_erase_requested: null,
	/** メールは未達だが、アプリ内通知で知らせている。電話での連絡が要らないため、画面だけに出す（#2267） */
	check_contact: null,
	/** 店舗が自分で «折り返し連絡» として登録した予約（#2368） */
	callback: null,
};

/** 履歴（audit）の操作のうち、知らせるもの。履歴を残す所を通れば、必ず通知も出る */
export const ALERT_OF_AUDIT: Readonly<Record<string, AlertEvent>> = {
	"store.verified": "store.review",
	"store.verification_rejected": "store.review",
	"store.verification_revoked": "store.review",
	"campaign.approved": "campaign.reviewed",
	"campaign.rejected": "campaign.reviewed",
	"campaign.settled": "campaign.settled",
	"campaign.adjusted": "campaign.settled",
	"member.role_changed": "member.changed",
	"member.suspended": "member.changed",
	"member.removed": "member.changed",
	"member.second_factor_reset": "login.protection_removed",
	"owner_transfer.requested": "owner_transfer.changed",
	"owner_transfer.accepted": "owner_transfer.changed",
	"owner_transfer.completed": "owner_transfer.changed",
	"owner_transfer.cancelled": "owner_transfer.changed",
	"payment_account.opened": "payout.changed",
	"payment_account.payout_schedule_changed": "payout.changed",
	"payment_account.stores_changed": "payout.changed",
	"audit.exported": "data.exported",
	"guest.exported": "data.exported",
	"export.created": "data.exported",
	"organization.closed": "organization.changed",
	"ai_connection.created": "ai.connected",
	"organization.restored": "organization.changed",
	"security.updated": "organization.changed",
};

/** 既定の「毎朝の予約一覧」は、開店の 3 時間前 */
export const DAILY_LIST_LEAD_MINUTES = 180;

export type AlertRuleRow = { event: string; channels: readonly string[]; sendAtMinute: number | null };
/** その店で、メールを送るか */
export function sendsEmail(event: AlertEvent, rows: readonly AlertRuleRow[]): boolean {
	const level = ALERTS[event].email;
	if (level === "always" || level === "none") return level === "always";
	const row = rows.find((item) => item.event === event);
	return row ? row.channels.includes("email") : level === "on";
}

/**
 * 「止めた通知がどこにも届かない」設定になっていないか。
 * 必ず送る通知に、受け取る宛先が 1 件も無いものを返す。
 */
export function unreachableAlerts(
	recipients: readonly { isVerified: boolean; events: readonly string[] }[],
): AlertEvent[] {
	const active = recipients.filter((row) => row.isVerified);
	return STORE_ALERT_EVENTS.filter(
		(event) =>
			ALERTS[event].email === "always" && !active.some((row) => row.events.length === 0 || row.events.includes(event)),
	);
}

/**
 * お客様の姓。氏名に空白が無いと、どこまでが姓か分からない。フルネームを外へ出すより、名前を出さない
 */
export function surnameOf(name: string | null | undefined): string | null {
	const parts = (name ?? "").trim().split(/[\s\u3000]+/);
	return parts.length > 1 && parts[0] ? parts[0] : null;
}

// ---- 文 ----

/** 差し込む値。値がそのまま画面とメールに出るので、秘密・お客様の連絡先を入れない */
export type AlertParams = {
	storeName?: string | null;
	/** 対象の担当者の名前（お客様ではない） */
	personName?: string | null;
	actorName?: string | null;
	action?: string | null;
	device?: string | null;
	/** 件名。掲載の停止と解除では、対象の料理名・題名・投稿の URL */
	subject?: string | null;
	/** 運営が書いた文（お知らせの本文・掲載を停止した理由） */
	body?: string | null;
	/** 掲載を停止したもの、または停止を解除したもの */
	contentKind?: "menu_photo" | "post" | "photo" | "news" | "reply";
	/** 成立する日時（ISO） */
	until?: string | null;
};
export type AlertText = { title: string; body: string };

/** 会社の通知は、日本の時刻で書く（店舗ごとの時刻帯ではなく、会社の手続きのため） */
const untilText = (iso: string | null | undefined) => {
	if (!iso) return "";
	const at = new Date(Date.parse(iso) + 9 * 60 * 60_000);
	return `${at.getUTCMonth() + 1}月${at.getUTCDate()}日 ${at.getUTCHours()}:${String(at.getUTCMinutes()).padStart(2, "0")}に成立します。`;
};
const by = (name: string | null | undefined) => (name ? `${name}さんが` : "");
const person = (params: AlertParams) => (params.personName ? `${params.personName}さん` : "メンバー");
const CONTENT_NAMES = {
	menu_photo: "料理の写真・動画",
	post: "SNS の投稿",
	photo: "店舗の写真",
	news: "お知らせ",
	reply: "口コミへの返信",
} as const;
const contentName = (p: AlertParams) => (p.contentKind ? CONTENT_NAMES[p.contentKind] : "内容");
/** 空の行を除いて、改行でつなぐ */
const lines = (...rows: readonly (string | null | undefined)[]) => rows.filter(Boolean).join("\n");
/** 掲載の停止の後に、店舗が行える操作。写真・動画と投稿は、同じものの登録を API が断る */
const AFTER_STOP = {
	menu_photo: "同じ写真・動画は登録できません。「メニュー」の画面から、別の写真・動画を登録できます。",
	post: "同じ投稿は登録できません。「動画・投稿」の画面から、別の投稿を登録できます。",
	photo: "同じ写真は公開できません。「写真」の画面から、別の写真を登録できます。",
	news: "「お知らせ」の画面で内容を変更すると、再度公開できます。",
	reply: "「口コミ・修正依頼」の画面から、内容を変更して再度返信できます。",
} as const;
/** 停止の解除の後に、店舗が行う操作 */
const AFTER_LIFT = {
	menu_photo: "自動では表示に戻りません。掲載する場合は、「メニュー」の画面で料理に登録し直してください。",
	post: "表示の状態と料理との関連付けを、「動画・投稿」の画面で確認してください。",
	photo:
		"自動では表示に戻りません。掲載する場合は、「写真」の画面で公開してください。メイン写真に使用する場合は、設定し直してください。",
} as const;
const AUDIT_TEXTS: Readonly<Record<string, (params: AlertParams) => AlertText>> = {
	"store.verified": (p) => ({
		title: "店舗の確認が完了しました",
		body: `${p.storeName ?? "店舗"}のネット予約の受付を開始できます。`,
	}),
	"store.verification_rejected": (p) => ({
		title: "店舗の確認ができませんでした",
		body: `${p.storeName ?? "店舗"}の確認の画面で理由をご確認のうえ、再度お手続きください。`,
	}),
	"store.verification_revoked": (p) => ({
		title: "店舗の確認が取り消されました",
		body: `${p.storeName ?? "店舗"}のネット予約の受付を停止しました。`,
	}),
	"content.unpublished": (p) => ({
		title: `${contentName(p)}の掲載を停止しました`,
		body: lines(
			`なに食べよ運営が、${p.storeName ?? "店舗"}の${contentName(p)}の掲載を停止しました。`,
			p.subject && `対象: ${p.subject}`,
			`理由: ${p.body ?? "お問い合わせください"}`,
			p.contentKind && AFTER_STOP[p.contentKind],
		),
	}),
	"content.stop_lifted": (p) => ({
		title: `${contentName(p)}の掲載の停止を解除しました`,
		body: lines(
			`なに食べよ運営が、${p.storeName ?? "店舗"}の${contentName(p)}の掲載の停止を解除しました。`,
			p.subject && `対象: ${p.subject}`,
			p.body && `停止した理由: ${p.body}`,
			AFTER_LIFT[p.contentKind === "post" || p.contentKind === "photo" ? p.contentKind : "menu_photo"],
		),
	}),
	"campaign.approved": (p) => ({
		title: "投稿の募集が承認されました",
		body: `${p.storeName ?? "店舗"}の募集の画面からお支払いいただくと、期間の初日に募集を開始します。`,
	}),
	"campaign.rejected": (p) => ({
		title: "投稿の募集が差し戻されました",
		body: `${p.storeName ?? "店舗"}の募集の画面で理由をご確認のうえ、内容を変更して再度ご提出ください。`,
	}),
	"campaign.settled": (p) => ({
		title: "投稿の募集の精算が確定しました",
		body: `${p.storeName ?? "店舗"}の募集の画面で、成果・投稿者への報酬・返金額をご確認ください。`,
	}),
	"campaign.adjusted": (p) => ({
		title: "投稿の募集の返金額が変わりました",
		body: `精算の確定後に対象外の成果が見つかったため、該当する額を追加で返金します。${p.storeName ?? "店舗"}の募集の画面で、投稿者への報酬と返金額をご確認ください。`,
	}),
	"ai_connection.created": (p) => ({
		title: "AI サービスが接続されました",
		body: `${by(p.actorName)}接続を許可しました。お心当たりがない場合は、設定の「AI サービスとの接続」で解除してください。`,
	}),
	"member.role_changed": (p) => ({
		title: `${person(p)}の役割が変更されました`,
		body: `${by(p.actorName)}変更しました。`,
	}),
	"member.suspended": (p) => ({
		title: `${person(p)}の利用が停止されました`,
		body: `${by(p.actorName)}停止しました。`,
	}),
	"member.removed": (p) => ({
		title: `${person(p)}がメンバーから削除されました`,
		body: `${by(p.actorName)}削除しました。`,
	}),
	"member.second_factor_reset": (p) => ({
		title: "二段階認証が解除されました",
		body: `${by(p.actorName)}解除しました。次回ログイン時に、再度設定してください。`,
	}),
	"owner_transfer.requested": (p) => ({
		title: "オーナーの移譲が申請されました",
		body: `${by(p.actorName)}${person(p)}への移譲を申請しました。`,
	}),
	"owner_transfer.accepted": (p) => ({
		title: "オーナーの移譲が承諾されました",
		body: `${untilText(p.until)}お心当たりがない場合は、それまでに取り消してください。`,
	}),
	"owner_transfer.completed": (p) => ({
		title: "オーナーの移譲が成立しました",
		body: `${person(p)}がオーナーになりました。受取口座の変更は 7 日間できません。`,
	}),
	"owner_transfer.cancelled": () => ({
		title: "オーナーの移譲が取り消されました",
		body: "オーナーは変わっていません。",
	}),
	"payment_account.opened": (p) => ({
		title: "売上の受取口座の設定が開かれました",
		body: `${by(p.actorName)}設定の画面を開きました。`,
	}),
	"payment_account.payout_schedule_changed": (p) => ({
		title: "売上の入金日が変更されました",
		body: `${by(p.actorName)}変更しました。`,
	}),
	"payment_account.stores_changed": (p) => ({
		title: "受取口座を利用する店舗が変更されました",
		body: `${by(p.actorName)}変更しました。`,
	}),
	"organization.closed": (p) => ({
		title: "解約の手続きが完了しました",
		body: `${by(p.actorName)}手続きしました。${CLOSING_GRACE_DAYS}日以内は、データのダウンロードと利用の再開ができます。`,
	}),
	"organization.restored": (p) => ({ title: "利用を再開しました", body: `${by(p.actorName)}再開しました。` }),
	"security.updated": (p) => ({
		title: "二段階認証の必須設定が変更されました",
		body: `${by(p.actorName)}変更しました。`,
	}),
};
const exported = (p: AlertParams): AlertText => ({
	title: "データがダウンロードされました",
	body: `${by(p.actorName)}ダウンロードしました。`,
});

/** 会社とログインの通知の文。画面の一覧とメールで同じものを使う */
export function alertText(event: AlertEvent, params: AlertParams): AlertText {
	const text = params.action ? AUDIT_TEXTS[params.action] : undefined;
	if (text) return text(params);
	switch (event) {
		case "data.exported":
			return exported(params);
		case "login.new_device":
			return {
				title: "新しい端末からログインがありました",
				body: `${params.device ?? "はじめての端末"}からのログインです。お心当たりがない場合は、アカウントの画面ですべての端末からログアウトし、パスワードを変更してください。`,
			};
		case "support.replied":
			return { title: "お問い合わせに返信がありました", body: params.subject ?? "" };
		case "service.announced":
			return { title: params.subject ?? "なに食べよ運営からのお知らせ", body: params.body ?? "" };
		default:
			return { title: "お知らせ", body: "" };
	}
}

const CONTENT_PATHS = { menu_photo: "menus", post: "videos", photo: "photos", news: "news", reply: "voices" } as const;
/** 通知を選択したときに開く画面 */
export function alertPath(
	event: AlertEvent,
	storeId: string | null,
	params: AlertParams & { threadId?: string },
): string {
	switch (event) {
		case "store.review":
			if (storeId && params.contentKind) return `/app/${storeId}/${CONTENT_PATHS[params.contentKind]}`;
			return storeId ? `/app/${storeId}/setup` : "/app/org";
		case "campaign.reviewed":
		case "campaign.settled":
			return storeId ? `/app/${storeId}/ads` : "/app";
		case "member.changed":
		case "owner_transfer.changed":
			return "/app/org/members";
		case "ai.connected":
			return storeId ? `/app/${storeId}/settings/ai` : "/app";
		case "login.new_device":
		case "login.protection_removed":
			return "/app/me";
		case "payout.changed":
			return "/app/org/payouts";
		case "data.exported":
			return "/app/org/audit";
		case "organization.changed":
			return params.action === "security.updated" ? "/app/org/security" : "/app";
		case "support.replied":
			return params.threadId ? `/app/help?thread=${params.threadId}` : "/app/help";
		case "service.announced":
			return "/app/notifications";
		default:
			return storeId ? `/app/${storeId}/inbox` : "/app";
	}
}
