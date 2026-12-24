import type { VerificationState } from "@shared/contracts/stores";
import { defineMessages } from "../../../lib/i18n";

export const verifyMessages = defineMessages(
	{
		lead: "この店の方だと確かめます。終わるまで、店の情報はお客様に出ません。",
		verified: "本人確認が済んでいます",
		verifiedBody: "{date} に確かめました。店ページの公開と、ネット予約が使えます。",
		waitNote: "待っているあいだも、ほかの設定を先に進められます。",
		choose: "確かめ方を選んでください",
		// 電話・SMS
		callTo: "番号の末尾 {tail} へかけます",
		textTo: "番号の末尾 {tail} へ送ります",
		callStart: "電話をかける",
		textStart: "SMS を送る",
		left: "今日はあと {n} 回",
		codeTitleCall: "電話でお伝えした 6 桁を入れてください",
		codeTitleText: "SMS で届いた 6 桁を入れてください",
		code: "6 桁の番号",
		codeUntil: "{time} まで使えます・あと {n} 回入れられます",
		confirm: "確かめる",
		resend: "もう一度出す",
		codeExpired: "この番号は使えなくなりました。もう一度出すか、ほかの方法を選んでください。",
		mockTitle: "お試し: 本物の電話や SMS は届きません",
		mockBody: "届くはずの番号は {code} です。そのまま入れると先へ進みます。",
		otherMethods: "ほかの方法にする",
		attemptsLeft: "番号が違います。あと {n} 回入れられます。",
		// 公式サイト
		siteOn: "{url} の中に置きます",
		siteStart: "目印を作る",
		siteTitle: "公式サイトに目印を置いてください",
		siteStep1: "次の 1 行を、トップページの <head> の中に貼ります。サイトを作った人に、そのまま送っても大丈夫です。",
		siteStep2: "公開できたら、下のボタンを押してください。見に行って確かめます。",
		siteCheck: "目印を確かめる",
		siteUnreachable: "{url} を開けませんでした。サイトが動いているかを確かめて、もう一度押してください。",
		siteNoMark: "目印が見つかりませんでした。公開されているか、<head> の中にあるかを確かめてください。",
		siteDone: "確かめが終わったら、目印は消して構いません。",
		// 書類
		documentBody: "営業許可証・開業届・公共料金の請求書など、店名と住所が載ったもの。スマホの写真でも構いません。",
		documentPick: "書類を選ぶ",
		documentSend: "この書類を出す",
		documentLimit: "PDF・JPG・PNG、10MB まで。書類は確かめるためだけに使い、30 日で消します。",
		documentSending: "送っています",
		documentTooLarge: "10MB を超えています。小さくするか、写真で撮り直してください。",
		// 待ち
		reviewTitle: "運営が確かめています",
		reviewBody: "{date} に受け付けました。結果はメールと、この画面でお知らせします。",
		reviewDocument: "書類を出し直す",
		rejectedTitle: "確かめられませんでした",
		disputeClaimant: "この店は、別の会社がすでに登録しています",
		disputeClaimantBody:
			"引き継ぎの確かめに入りました。いまの登録者の返事を {date} まで待って、運営が決めます。それまでは、設定と台帳だけ使えます。",
		disputeCurrent: "別の会社が、この店の登録を申し出ています",
		disputeCurrentBody:
			"心当たりがなければ、{date} までに営業許可証などの書類を出してください。店の表示はそのまま続きます。",
		disputeKept: "引き継ぎは認められませんでした。詳しくは運営からの連絡を見てください。",
		newPending: "«{name}» を新しい店として登録する申請を、運営が確かめています",
		newPendingBody: "確かめが終わると、店のページができます。待つあいだに書類を出しておくと、早く終わります。",
		newRejected: "新しい店の申請は通りませんでした",
		noRestaurant: "練習用の店なので、本人確認はありません。",
	},
	{ lead: "We check that you run this store. Nothing is shown to guests until this is done.", verified: "Verified" },
);
type Reason = NonNullable<VerificationState["methods"][number]["reason"]>;
export const methodReasonMessages = defineMessages<Reason>({
	no_restaurant: "新しい店の申請が通ると使えます",
	no_phone: "こちらの記録に、店の電話がありません",
	not_mobile: "店の電話が固定電話なので使えません",
	is_mobile: "店の電話が携帯なので、SMS を使ってください",
	no_website: "こちらの記録に、公式サイトがありません",
	limit_reached: "今日の回数を使い切りました。明日また使えます",
});
