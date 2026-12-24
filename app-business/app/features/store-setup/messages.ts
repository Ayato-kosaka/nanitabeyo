import type { ApiErrorCode } from "@shared/contracts/errors";
import type { RejectCode, ValueSource, VerificationMethod } from "@shared/contracts/stores";
import { defineMessages } from "../../lib/i18n";

/** 断られた理由。次に何をすればよいかまで書く */
export const failures: Partial<Record<ApiErrorCode, string>> = {
	PERMISSION_DENIED: "この操作は、いまの役割ではできません。オーナーか店長に頼んでください。",
	EDITED_BY_OTHERS: "ほかの人が先に直していました。新しい内容を読み直したので、確かめてからもう一度保存してください。",
	NOT_READY_TO_PUBLISH: "まだ公開できません。足りないものを先に入れてください。",
	RESERVATIONS_AFFECTED: "確かめている間に、この日の予約が増えました。もう一度確かめてください。",
	VERIFICATION_CODE_WRONG: "番号が違います。もう一度確かめてください。",
	VERIFICATION_CODE_EXPIRED: "番号の期限が切れたか、まちがいが 5 回になりました。新しい番号を出してください。",
	VERIFICATION_METHOD_UNAVAILABLE: "この確かめ方は、いまは使えません。ほかの方法を選んでください。",
	VERIFICATION_NOT_PENDING: "この申請は、もうほかの人が決めています。一覧を読み直しました。",
	WEBSITE_MARK_NOT_FOUND: "公式サイトに目印が見つかりませんでした。",
	CHANGE_REQUEST_PENDING: "同じ申請を、いま運営が確かめています。",
	STORE_NOT_VERIFIED: "店の本人確認が終わると使えます。",
	STORE_ALREADY_VERIFIED: "この店の本人確認は、もう済んでいます。",
	OUTSIDE_CALL_HOURS: "電話は 9:00〜22:00 にかけられます。時間になってから押すか、ほかの方法を選んでください。",
	TOO_MANY_REQUESTS: "今日はもう頼めません。明日もう一度か、ほかの方法を選んでください。",
	DOCUMENT_NOT_ACCEPTED: "このファイルは受け取れません。10MB までの PDF・JPG・PNG にしてください。",
	ALREADY_EXISTS: "もう入っています。画面を読み直しました。",
	SLUG_TAKEN: "この文字列は、ほかの店が使っています。別の文字列にしてください。",
	HOURS_INVALID: "営業時間に、重なりか逆になっている所があります。",
	DATE_IN_PAST: "過ぎた日は変えられません。",
	LOCATION_REQUIRED: "店の位置（緯度と経度）を入れてください。",
	OWNERSHIP_IN_DISPUTE: "この店は、別の会社も名乗り出ています。運営が確かめ終わるまでお待ちください。",
	RESTAURANT_NOT_FOUND: "この店が見つかりません。もう一度さがしてください。",
	STORE_NOT_FOUND: "この店はもうありません。",
	REFERENCE_NOT_FOUND: "もう消えています。画面を読み直しました。",
	TRY_AGAIN: "いま保存できませんでした。もう一度押してください。",
	VALIDATION_ERROR: "入れた内容を確かめてください。",
};
export const failureMessages = defineMessages(
	{
		offline: "インターネットにつながっていません。つながってから、もう一度押してください。",
		server: "システム側の問題で保存できませんでした。入れた内容は残っています。もう一度押してください。",
		rateLimited: "続けて押されたので、少し止めています。1 分ほどたってから押してください。",
		expired: "ログインの期限が切れました。入り直してください。",
		factorNeeded: "6 桁の数字を確かめると進めます。もう一度押してください。",
		unknown: "保存できませんでした。もう一度押してください。",
	},
	{
		offline: "You're offline. Please try again once you're connected.",
		server: "Something went wrong on our side. What you entered is still here. Please try again.",
		unknown: "Couldn't save. Please try again.",
	},
);

/** 値の出どころ。店の人が «だれが入れた値か» を見て、直すか消すかを決める */
export const sourceMessages = defineMessages<ValueSource>({
	owner: "店が入れた",
	official_site: "公式サイトから",
	user: "お客様が入れた",
	import: "公開の資料から",
	none: "まだありません",
});
export const methodMessages = defineMessages<VerificationMethod>(
	{
		phone_call: "店の電話に、自動音声で番号を伝える",
		sms: "店の携帯へ、番号を SMS で送る",
		website: "店の公式サイトに目印を置く",
		document: "営業許可証などの書類を出す",
	},
	{ phone_call: "Automated call to the store", sms: "Text the store's mobile" },
);
export const rejectMessages = defineMessages<RejectCode>({
	unreadable: "書類の文字が読めませんでした。明るい所で、全体が入るように撮り直してください。",
	name_mismatch: "書類の店名と、登録した店名が違います。",
	address_mismatch: "書類の住所と、登録した住所が違います。",
	expired_document: "書類の期限が切れています。いまの書類を出してください。",
	not_a_restaurant: "飲食店だと確かめられませんでした。",
	duplicate: "同じ店がもう登録されています。店をさがして選び直してください。",
	insufficient_evidence: "この店の方だと確かめられませんでした。営業許可証を出してください。",
	other: "確かめられませんでした。詳しくは運営からの連絡を見てください。",
});
export const commonMessages = defineMessages(
	{
		saved: "保存しました",
		save: "保存する",
		cancel: "やめる",
		close: "閉じる",
		later: "あとで",
		copy: "写す",
		copied: "写しました",
		copyFailed: "写せませんでした。文字を選んで写してください。",
		remove: "消す",
		edit: "直す",
		noFetchedAt: "{source}",
		fetched: "{source}・{date} に取得",
		weekdaysAll: "毎日",
	},
	{ saved: "Saved", save: "Save", cancel: "Cancel", close: "Close", later: "Later", copy: "Copy", copied: "Copied" },
);
