import type { VerificationState } from "@shared/contracts/stores";
import { defineMessages } from "../../../lib/i18n";

export const verifyMessages = defineMessages(
	{
		lead: "この店舗の運営者であることを確認します。完了するまで、店舗の情報はお客様に表示されません。",
		verified: "本人確認は完了しています",
		verifiedBody: "{date}に確認しました。店舗ページの公開とネット予約が利用できます。",
		waitNote: "確認を待つ間も、ほかの設定を進められます。",
		choose: "確認方法を選択してください",
		// 電話・SMS
		callTo: "末尾 {tail} の番号に電話します",
		textTo: "末尾 {tail} の番号に送信します",
		callStart: "確認の電話を受ける",
		textStart: "SMS を送信する",
		left: "本日はあと{n}回",
		codeTitleCall: "電話でお伝えした6桁の確認コードを入力してください",
		codeTitleText: "SMS で送信した6桁の確認コードを入力してください",
		code: "6桁の確認コード",
		codeUntil: "{time} まで有効・あと{n}回入力できます",
		confirm: "確認する",
		resend: "確認コードを再発行する",
		codeExpired: "この確認コードは無効になりました。再発行するか、ほかの方法を選択してください。",
		mockTitle: "テスト: 実際の電話や SMS は送信されません",
		mockBody: "確認コードは {code} です。入力すると次へ進みます。",
		otherMethods: "ほかの方法を選択する",
		wrongCode: "確認コードが正しくありません",
		// 公式サイト
		siteOn: "{url} に設置します",
		siteStart: "確認用コードを発行する",
		siteTitle: "公式サイトに確認用コードを設置してください",
		siteStep1:
			"次の1行を、トップページの <head> の中に貼り付けます。サイトの制作会社に、このまま転送していただけます。",
		siteStep2: "公開後、下のボタンを選択してください。設置されているかを確認します。",
		siteCheck: "設置を確認する",
		siteUnreachable: "{url} を開けませんでした。サイトが表示されるかを確認してから、再度お試しください。",
		siteNoMark: "確認用コードが見つかりませんでした。公開されているか、<head> の中にあるかを確認してください。",
		siteDone: "確認が完了したら、コードは削除して構いません。",
		// 書類
		documentBody:
			"営業許可証・開業届・公共料金の請求書など、店名と住所が記載されたもの。スマートフォンで撮影した写真でも構いません。",
		documentPick: "書類を選択する",
		documentSend: "この書類を提出する",
		documentLimit: "PDF・JPG・PNG、10MB まで。書類は本人確認にのみ使用し、30日後に削除します。",
		documentSending: "送信しています",
		documentTooLarge: "10MB を超えています。サイズを小さくするか、再度撮影してください。",
		// 待ち
		reviewTitle: "運営が確認しています",
		reviewBody: "{date}に受け付けました。結果は、この画面に表示します。",
		reviewDocument: "書類を再提出する",
		rejectedTitle: "本人確認ができませんでした",
		disputeClaimant: "この店舗は、別の会社がすでに登録しています",
		disputeClaimantBody:
			"現在の登録者からの返答を{date}まで待ち、運営が登録者を判断します。営業許可証などの書類を提出してください。結果が出るまでは、設定と台帳のみ利用できます。",
		disputeCurrent: "別の会社から、この店舗の登録の申請がありました",
		disputeCurrentBody:
			"お心当たりがない場合は、{date}までに営業許可証などの書類を提出してください。店舗の表示はそのまま続きます。",
		disputeSent: "{date}に書類を受け付けました。運営が確認し、結果をこの画面に表示します。",
		disputeKept: "登録者の変更は認められませんでした。追加の書類がある場合は、下から提出してください。",
		newPending: "「{name}」を新しい店舗として登録する申請を、運営が確認しています",
		newPendingBody: "確認が完了すると、店舗のページが作成されます。書類を先に提出していただくと、確認の期間を短縮できます。",
		newRejected: "新しい店舗の申請は承認されませんでした",
		noRestaurant: "練習用の店舗のため、本人確認は不要です。",
	},
	{ lead: "We check that you run this store. Nothing is shown to guests until this is done.", verified: "Verified" },
);
type Reason = NonNullable<VerificationState["methods"][number]["reason"]>;
export const methodReasonMessages = defineMessages<Reason>({
	no_restaurant: "新しい店舗の申請が承認されると利用できます",
	no_phone: "登録されている店舗の電話番号がありません",
	not_mobile: "店舗の電話が固定電話のため利用できません",
	is_mobile: "店舗の電話が携帯電話のため、SMS をご利用ください",
	no_website: "登録されている公式サイトがありません",
	limit_reached: "本日の上限に達しました。翌日以降に利用できます",
});
