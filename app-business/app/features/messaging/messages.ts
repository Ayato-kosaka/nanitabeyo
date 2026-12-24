import type { MessageError, MessageStatus } from "@shared/contracts/messaging";
import type { EDITABLE_KINDS, MessageKind, MessageLanguage } from "@shared/domain/messaging";
import { defineMessages } from "../../lib/i18n";

/** お知らせの種類の名前。文面の画面・送信履歴・受付箱で同じ言葉を使う */
export const messageKindMessages = defineMessages<MessageKind>(
	{
		confirmed: "予約の確定",
		requested: "仮予約の受付（承認待ち）",
		request_declined: "予約のお断り",
		changed: "予約の変更",
		cancelled: "予約の取消",
		reminder: "来店前の確認",
		waitlist_open: "空席のお知らせ",
		walk_in_ready: "順番のお知らせ",
		payment_request: "支払いのお願い",
		fee_charged: "キャンセル料の受領",
		thanks: "来店のお礼",
		closure: "臨時休業",
	},
	{
		confirmed: "Confirmed",
		requested: "Request received",
		request_declined: "Declined",
		changed: "Changed",
		cancelled: "Cancelled",
		reminder: "Reminder",
		waitlist_open: "A table opened up",
		walk_in_ready: "Your turn",
	},
);
/** お客様に届かなかった理由 */
export const messageErrorMessages = defineMessages<MessageError>({
	no_contact: "連絡先がありません",
	address_invalid: "宛先の形式が正しくありません",
	address_unknown: "宛先が見つかりません",
	blocked_by_guest: "お客様が受信を拒否しています",
	provider_down: "配信サービスに障害がありました",
	provider_refused: "配信サービスが受け付けませんでした",
	too_late: "予約の時刻を過ぎたため送信しませんでした",
});
export const messageStatusMessages = defineMessages<MessageStatus>(
	{
		queued: "送信待ち",
		sent: "送信済み",
		delivered: "到達",
		bounced: "未達",
		failed: "送信失敗",
		skipped: "未送信",
	},
	{ queued: "Queued", sent: "Sent", delivered: "Delivered", bounced: "Bounced", failed: "Failed", skipped: "Skipped" },
);
export const languageMessages = defineMessages<MessageLanguage>(
	{ ja: "日本語", en: "英語", "zh-Hant": "中国語（繁体字）", "zh-Hans": "中国語（簡体字）", ko: "韓国語" },
	{
		ja: "Japanese",
		en: "English",
		"zh-Hant": "Chinese (Traditional)",
		"zh-Hans": "Chinese (Simplified)",
		ko: "Korean",
	},
);

export const messagingMessages = defineMessages(
	{
		title: "お客様への通知文",
		lead: "予約の確定・変更・取消のときに、お客様へ自動で送る文面を設定します。",
		tabs: "表示",
		texts: "文面",
		sending: "配信の設定",
		log: "送信履歴",
		practiceTitle: "お試し中のため、お客様には届きません",
		practiceBody: "メールと SMS は実際には送信せず、送信履歴だけを残します。",
		// 文面
		kinds: "お知らせの種類",
		channel: "送信方法",
		email: "メール",
		sms: "SMS",
		language: "言語",
		deliveryHint:
			"メールアドレスがある方にはメール、ない方には SMS で送信します。言語は、お客様が予約時に選んだものになります。",
		edited: "編集済み",
		subject: "件名",
		body: "本文",
		insert: "差し込み項目",
		insertHint: "選択すると本文に挿入されます。送信時に、お客様ごとの内容に置き換わります。",
		preview: "プレビュー",
		smsSize: "{n}字（SMS {segments}通分）",
		reset: "初期の文面に戻す",
		resetTitle: "初期の文面に戻しますか？",
		resetBody: "編集した文面は削除されます。",
		resetDone: "初期の文面に戻しました",
		saved: "保存しました。次の送信から反映されます",
		test: "自分にテスト送信する",
		tested: "{to}に送信しました",
		testedPractice: "{to}への送信を記録しました（お試しのため届きません）",
		when: "送信日時",
		status: "状態",
		// 入力の誤り
		emptySubject: "件名を入力してください",
		emptyBody: "本文を入力してください",
		tooLong: "{max}文字以内で入力してください",
		missing: "「{name}」は必須です。差し込み項目から追加してください",
		unknown: "「{name}」は利用できません。差し込み項目から選択してください",
		// 配信の設定
		remind: "来店前の確認を送信する",
		remindHint: "来店前に予約の内容をお知らせし、無断キャンセルを防ぎます。",
		remindWhen: "送信する時期",
		remindBefore: "来店の{n}時間前",
		remindDay: "来店の1日前",
		remindDays: "来店の{n}日前",
		remindNote: "この時期より後に入った予約には送信しません。",
		replyTo: "返信先のメールアドレス",
		replyToHint: "お客様がメールに返信したときの宛先です。",
		replyToBad: "メールアドレスの形式が正しくありません",
		settingsSaved: "保存しました",
		// 記録
		filter: "絞り込み",
		all: "すべて",
		notDelivered: "未達・未送信",
		emptyLog: "送信履歴はありません",
		emptyLogBody: "お客様に送信した内容が、ここに残ります。",
		noneFailed: "未達・未送信のものはありません",
		more: "さらに表示する",
		to: "宛先",
		noRecipient: "宛先なし",
		hiddenBody: "送信した文面を閲覧する権限がありません",
		openReservation: "予約を開く",
		resend: "再送する",
		resent: "再送しました",
	},
	{
		title: "Messages to guests",
		texts: "Templates",
		sending: "Sending",
		log: "Sent",
		email: "Email",
		sms: "SMS",
		subject: "Subject",
		body: "Body",
		preview: "What guests see",
		reset: "Restore default",
		test: "Send to me",
		more: "Load more",
		resend: "Send again",
	},
);

/** いつ送られるか。種類の名前だけだと «変更» が誰の変更か分からない */
export const whenMessages = defineMessages<Extract<MessageKind, (typeof EDITABLE_KINDS)[number]>>({
	confirmed: "予約が確定したときに送信します。",
	requested: "店舗の承認が必要な予約を受け付けたときに送信します。",
	request_declined: "店舗が予約をお断りしたとき、または期限までに承認しなかったときに送信します。",
	changed: "日時・人数・コースを変更したときに送信します。続けて変更した場合は、1 通にまとめて送信します。",
	cancelled: "予約を取り消したときに送信します。すぐに元に戻した場合は送信しません。",
	reminder: "「配信の設定」で決めた時期に送信します。",
	waitlist_open: "キャンセル待ちのお客様に、席が空いたことを連絡するときに送信します。",
	walk_in_ready: "順番待ちのお客様に、順番が来たことを連絡するときに送信します。",
});
