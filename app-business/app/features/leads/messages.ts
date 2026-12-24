import type { LeadStatus } from "@shared/contracts/leads";
import { defineMessages } from "../../lib/i18n";

/** 運営だけの画面。日本語だけで持つ */
export const leadMessages = defineMessages({
	title: "導入の申込み",
	lead: "店舗向けサイトのフォームで受け付けた申込みです。未対応の申込みは、受付の古い順に表示しています。",
	filter: "状態",
	open: "未対応・対応中",
	closed: "終了",
	spam: "迷惑",
	noneOpen: "未対応の申込みはありません",
	noneClosed: "終了した申込みはありません",
	noneSpam: "迷惑と判定した申込みはありません",
	more: "続きを表示する",
	contact: "お名前",
	email: "メールアドレス",
	phone: "電話番号",
	message: "ご相談の内容",
	receivedAt: "受付日時",
	repliedAt: "返信日時",
	notReplied: "未返信",
	source: "参照元",
	purgeAt: "削除予定日",
	purged: "保存期間が過ぎたため、店舗名と連絡先は削除しました。",
	status: "対応の状況",
	note: "運営用メモ",
	noteHint: "申込者には表示されません。",
	save: "保存する",
	saved: "保存しました",
	unchanged: "対応の状況またはメモを変更すると、保存できます。",
	reply: "メールを作成する",
	replied: "返信済みとして記録する",
	repliedDone: "返信日時を記録しました",
	unnamed: "（削除済み）",
});
export const leadStatusNames = defineMessages<LeadStatus>({
	new: "未対応",
	in_progress: "対応中",
	won: "導入決定",
	lost: "見送り",
	spam: "迷惑",
});
