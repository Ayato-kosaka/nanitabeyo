import type { ApiErrorCode } from "@shared/contracts/errors";
import type { RejectCode, ValueSource, VerificationMethod } from "@shared/contracts/stores";
import { defineMessages } from "../../lib/i18n";

/** 断られた理由。次に何をすればよいかまで書く */
export const failures: Partial<Record<ApiErrorCode, string>> = {
	PERMISSION_DENIED: "この操作を行う権限がありません。オーナーか店長に依頼してください。",
	EDITED_BY_OTHERS: "ほかの担当者が先に変更しました。最新の内容を読み込んだので、確認してから再度保存してください。",
	NOT_READY_TO_PUBLISH: "現在は公開できません。未完了の項目を先に設定してください。",
	RESERVATIONS_AFFECTED: "確認している間に、この日の予約が増えました。再度確認してください。",
	VERIFICATION_CODE_WRONG: "確認コードが正しくありません。再度確認してください。",
	VERIFICATION_CODE_EXPIRED: "確認コードの有効期限が切れたか、入力誤りが5回に達しました。新しい確認コードを発行してください。",
	VERIFICATION_METHOD_UNAVAILABLE: "この確認方法は現在利用できません。ほかの方法を選択してください。",
	VERIFICATION_NOT_PENDING: "この申請は、すでにほかの担当者が対応しました。一覧を更新しました。",
	WEBSITE_MARK_NOT_FOUND: "公式サイトに確認用コードが見つかりませんでした。",
	CHANGE_REQUEST_PENDING: "同じ内容の申請を、運営が確認しています。",
	STORE_NOT_VERIFIED: "店舗の本人確認が完了すると利用できます。",
	STORE_ALREADY_VERIFIED: "この店舗の本人確認は完了しています。",
	OUTSIDE_CALL_HOURS:
		"電話での確認は9:00〜22:00に受け付けています。時間内に再度お試しいただくか、ほかの方法を選択してください。",
	TOO_MANY_REQUESTS: "本日の上限に達しました。翌日に再度お試しいただくか、ほかの方法を選択してください。",
	DOCUMENT_NOT_ACCEPTED: "このファイルは受け付けられません。10MB までの PDF・JPG・PNG を選択してください。",
	ALREADY_EXISTS: "すでに登録されています。画面を更新しました。",
	SLUG_TAKEN: "この文字列は、ほかの店舗が使用しています。別の文字列にしてください。",
	HOURS_INVALID: "営業時間に、重複しているか前後が逆の箇所があります。",
	DATE_IN_PAST: "過去の日付は変更できません。",
	LOCATION_REQUIRED: "店舗の位置（緯度と経度）を入力してください。",
	OWNERSHIP_IN_DISPUTE: "この店舗は、別の会社からも登録の申請があります。運営の確認が終わるまでお待ちください。",
	RESTAURANT_NOT_FOUND: "この店舗が見つかりません。再度検索してください。",
	STORE_NOT_FOUND: "この店舗は削除されています。",
	REFERENCE_NOT_FOUND: "すでに削除されています。画面を更新しました。",
	IMPORT_FILE_NOT_ACCEPTED: "ファイルを読み込めませんでした。CSV形式のファイルか確認してください。",
	IMPORT_NOT_READY: "選択していない項目があります。内容を確認してください。",
	IMPORT_PLAN_CHANGED: "確認した後に、登録済みの内容が変更されました。件数を再度確認してください。",
	IMPORT_RUNNING: "ほかの取り込みを処理しています。終了してから、再度お試しください。",
	IMPORT_NOT_REVERTIBLE: "取り消しの期限（14日）を過ぎているか、すでに取り消されています。",
	STORE_IS_PRACTICE: "練習用の店舗では利用できません。",
	TRY_AGAIN: "保存できませんでした。再度お試しください。",
	VALIDATION_ERROR: "入力内容を確認してください。",
};
export const failureMessages = defineMessages(
	{
		offline: "インターネットに接続されていません。接続を確認してから、再度お試しください。",
		server: "システム側の問題で保存できませんでした。入力内容は残っています。再度お試しください。",
		rateLimited: "短い時間に操作が続いたため、一時的に制限しています。1分ほどおいてから、再度お試しください。",
		expired: "ログインの有効期限が切れました。再度ログインしてください。",
		factorNeeded: "二段階認証が必要です。再度お試しください。",
		unknown: "保存できませんでした。再度お試しください。",
	},
	{
		offline: "You're offline. Please try again once you're connected.",
		server: "Something went wrong on our side. What you entered is still here. Please try again.",
		unknown: "Couldn't save. Please try again.",
	},
);

/** 値の出どころ。店の人が «だれが入れた値か» を見て、直すか消すかを決める */
export const sourceMessages = defineMessages<ValueSource>({
	owner: "店舗が登録",
	official_site: "公式サイト",
	user: "お客様からの情報",
	import: "公開情報",
	none: "未登録",
});
export const methodMessages = defineMessages<VerificationMethod>(
	{
		phone_call: "店舗の電話に、自動音声で確認コードを通知する",
		sms: "店舗の携帯電話に、確認コードを SMS で送信する",
		website: "店舗の公式サイトに確認用コードを設置する",
		document: "営業許可証などの書類を提出する",
	},
	{ phone_call: "Automated call to the store", sms: "Text the store's mobile" },
);
export const rejectMessages = defineMessages<RejectCode>({
	unreadable: "書類の文字を読み取れませんでした。明るい場所で、全体が入るように再度撮影してください。",
	name_mismatch: "書類の店名と、登録した店名が一致しません。",
	address_mismatch: "書類の住所と、登録した住所が一致しません。",
	expired_document: "書類の有効期限が切れています。有効な書類を提出してください。",
	not_a_restaurant: "飲食店であることを確認できませんでした。",
	duplicate: "同じ店舗がすでに登録されています。店舗を検索して選択し直してください。",
	insufficient_evidence: "この店舗の関係者であることを確認できませんでした。営業許可証を提出してください。",
	other: "確認できませんでした。詳しくは運営からの連絡をご覧ください。",
});
export const commonMessages = defineMessages(
	{
		saved: "保存しました",
		save: "保存する",
		cancel: "戻る",
		close: "閉じる",
		later: "後で設定する",
		copy: "コピーする",
		copied: "コピーしました",
		copyFailed: "コピーできませんでした。文字を選択してコピーしてください。",
		remove: "削除する",
		edit: "編集する",
		noFetchedAt: "{source}",
		fetched: "{source}・{date}に取得",
		weekdaysAll: "毎日",
	},
	{ saved: "Saved", save: "Save", cancel: "Cancel", close: "Close", later: "Later", copy: "Copy", copied: "Copied" },
);
