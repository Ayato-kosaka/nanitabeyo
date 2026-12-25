import type { NoticeLanguage } from "../guestNotice";

/**
 * #2280 一般向けアプリに出す、投稿者への報酬の通知の文（プッシュ通知と «お知らせ» の一覧）。
 *
 * 【設計】
 * - 金額を入れない。端末のロック画面に出て、配信の会社も通る。額は、報酬の画面で確認する
 * - 受信の設定で停止できる種類（NOTIFICATION_CATEGORIES）には入れない。支払いの連絡であり、広告の案内ではない
 */
/** `notifications.target_table` */
export const REWARD_NOTICE = "ads_rewards";
/** `notifications.action_type` */
export const REWARD_NOTICE_KINDS = ["reward_confirmed", "reward_reversed", "payout_paid", "payout_failed"] as const;
export type RewardNoticeKind = (typeof REWARD_NOTICE_KINDS)[number];
export const isRewardNoticeKind = (value: unknown): value is RewardNoticeKind =>
	(REWARD_NOTICE_KINDS as readonly unknown[]).includes(value);

/** プッシュ通知に付ける data。タップすると報酬の画面を開く */
export type RewardNoticeData = { type: "rewards"; kind: RewardNoticeKind };

type Texts = Readonly<Record<RewardNoticeKind | "title", string>>;
const TEXTS: Readonly<Record<NoticeLanguage, Texts>> = {
	ja: {
		title: "投稿の募集と報酬",
		reward_confirmed: "募集の報酬が確定しました。報酬確定額と振込予定日を確認できます。",
		reward_reversed: "確定した報酬の一部または全部を取り消しました。取り消した額を確認できます。",
		payout_paid: "報酬を振り込みました。内訳を確認できます。",
		payout_failed: "報酬を振り込めませんでした。報酬は翌月に繰り越します。内容をご確認ください。",
	},
	en: {
		title: "Campaigns and rewards",
		reward_confirmed: "Your campaign reward is confirmed. You can check the amount and the transfer date.",
		reward_reversed: "Part or all of a confirmed reward has been reversed. You can check the amount.",
		payout_paid: "Your rewards have been transferred. You can check the breakdown.",
		payout_failed: "We could not transfer your rewards. They carry over to the next month. Please check the details.",
	},
	es: {
		title: "Campañas y recompensas",
		reward_confirmed: "Tu recompensa está confirmada. Puedes consultar el importe y la fecha de la transferencia.",
		reward_reversed: "Se ha anulado parte o la totalidad de una recompensa confirmada. Puedes consultar el importe.",
		payout_paid: "Hemos transferido tus recompensas. Puedes consultar el desglose.",
		payout_failed: "No hemos podido transferir tus recompensas. Pasan al mes siguiente. Consulta los detalles.",
	},
	fr: {
		title: "Campagnes et récompenses",
		reward_confirmed: "Votre récompense est confirmée. Vous pouvez consulter le montant et la date du virement.",
		reward_reversed: "Une récompense confirmée a été annulée en tout ou en partie. Vous pouvez consulter le montant.",
		payout_paid: "Vos récompenses ont été versées. Vous pouvez consulter le détail.",
		payout_failed:
			"Vos récompenses n’ont pas pu être versées. Elles sont reportées au mois suivant. Veuillez consulter le détail.",
	},
	ko: {
		title: "게시물 모집과 보상",
		reward_confirmed: "모집 보상이 확정되었습니다. 보상 확정액과 송금 예정일을 확인할 수 있습니다.",
		reward_reversed: "확정된 보상의 일부 또는 전부가 취소되었습니다. 취소된 금액을 확인할 수 있습니다.",
		payout_paid: "보상을 송금했습니다. 내역을 확인할 수 있습니다.",
		payout_failed: "보상을 송금하지 못했습니다. 보상은 다음 달로 이월됩니다. 내용을 확인해 주세요.",
	},
	zh: {
		title: "投稿征集与报酬",
		reward_confirmed: "征集的报酬已确定。您可以查看金额和预计汇款日期。",
		reward_reversed: "已确定的报酬被部分或全部取消。您可以查看取消的金额。",
		payout_paid: "报酬已汇出。您可以查看明细。",
		payout_failed: "报酬未能汇出，将结转至下个月。请查看详情。",
	},
	hi: {
		title: "अभियान और इनाम",
		reward_confirmed: "आपका इनाम पक्का हो गया है। आप राशि और ट्रांसफ़र की तारीख देख सकते हैं।",
		reward_reversed:
			"पक्के किए गए इनाम का कुछ हिस्सा या पूरा इनाम रद्द कर दिया गया है। आप रद्द की गई राशि देख सकते हैं।",
		payout_paid: "आपका इनाम ट्रांसफ़र कर दिया गया है। आप विवरण देख सकते हैं।",
		payout_failed: "आपका इनाम ट्रांसफ़र नहीं हो सका। यह अगले महीने में जुड़ जाएगा। कृपया विवरण देखें।",
	},
	ar: {
		title: "الحملات والمكافآت",
		reward_confirmed: "تم تأكيد مكافأتك. يمكنك الاطلاع على المبلغ وتاريخ التحويل.",
		reward_reversed: "تم إلغاء جزء من مكافأة مؤكدة أو كلها. يمكنك الاطلاع على المبلغ الملغى.",
		payout_paid: "تم تحويل مكافآتك. يمكنك الاطلاع على التفاصيل.",
		payout_failed: "تعذّر تحويل مكافآتك وستُرحَّل إلى الشهر التالي. يرجى الاطلاع على التفاصيل.",
	},
};
export const rewardNoticeText = (kind: RewardNoticeKind | "title", language: NoticeLanguage): string =>
	TEXTS[language][kind];
