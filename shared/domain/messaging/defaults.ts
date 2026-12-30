import type { MessageChannel, MessageKind, MessageLanguage, MessageText } from "./types";

/**
 * #2194 既定の文。店が直していない種類と言語はこれを送る。
 *
 * 【設計】
 * - 文は «最初の 1 行で何が起きたか分かる» 形にする。客は通知の 1 行目しか読まない
 * - #2267 SMS は、店舗名が 10 字以内で、URL のドメインが 14 字以内のとき、1 通（70 字）に収める。
 *   費用が通数に応じて発生し、2 通以上は端末によって順番が入れ替わるため。上限は試験で固定している。
 *   日時と人数は vars.ts の短い書き方になり、電話番号の行は、店舗が登録していなければ行ごと消える
 * - 日本語の SMS は、店舗名がそれより長い場合も 22 字までは 1 通に収める。長い分だけ render.ts の fitSms が短くする
 * - 広告の文（次回の割引など）を入れない。予約の連絡と広告では、送ってよい条件が違う
 */
type Line = { subject: string; lead: string; sms: string };
type Phrases = {
	greeting: string;
	/** 確認ページへの案内。url の無い種類では使わない */
	manage: string;
	footer: string;
	kinds: Readonly<Record<MessageKind, Line>>;
};

/** 確認ページの行を付ける種類 */
const HAS_LINK: ReadonlySet<MessageKind> = new Set(["confirmed", "requested", "changed", "reminder"]);
/** 予約の内容の行を付けない種類（文の中で日時を言っている） */
const HAS_NO_DETAILS: ReadonlySet<MessageKind> = new Set(["walk_in_ready", "thanks", "waitlist_open"]);

const JA: Phrases = {
	greeting: "{お名前} 様",
	manage: "ご予約の確認・変更・取り消しはこちらからできます。\n{確認ページ}",
	footer: "{店名}\n{店の電話}\n{店の住所}",
	kinds: {
		confirmed: {
			subject: "【{店名}】ご予約を承りました（{日時}）",
			lead: "ご予約ありがとうございます。次の内容で承りました。",
			sms: "{店名}\n予約確定{日時} {人数}\n{確認ページ}",
		},
		requested: {
			subject: "【{店名}】ご予約の希望を受け付けました（まだ確定していません）",
			lead: "ご予約の希望を受け付けました。まだ確定していません。お店が確認し、あらためてお知らせします。",
			sms: "{店名}\n仮予約(未確定){日時}\n{確認ページ}",
		},
		changed: {
			subject: "【{店名}】ご予約の内容が変わりました（{日時}）",
			lead: "ご予約の内容が次のように変わりました。",
			sms: "{店名}\n予約変更{日時} {人数}\n{確認ページ}",
		},
		cancelled: {
			subject: "【{店名}】ご予約を取り消しました（{日時}）",
			lead: "次のご予約を取り消しました。お心当たりのないときは、お店へご連絡ください。",
			sms: "{店名}\n{日時} {人数}のご予約を取り消しました。\n{店の電話}",
		},
		reminder: {
			subject: "【{店名}】ご来店をお待ちしています（{日時}）",
			lead: "ご予約の日が近づきました。お気をつけてお越しください。",
			sms: "{店名}\n来店確認{日時} {人数}\n{確認ページ}",
		},
		request_declined: {
			subject: "【{店名}】ご予約をお受けできませんでした（{日時}）",
			lead: "申し訳ございません。次のご希望は、お席の都合でお受けできませんでした。",
			sms: "{店名}\n申し訳ございません。{日時} {人数}のご予約はお受けできませんでした。\n{店の電話}",
		},
		waitlist_open: {
			subject: "【{店名}】お席が空きました（{日時}）",
			lead: "お待ちいただいていたお席が空きました。\n{日時} {人数}\n\n{締切}までお席を取っておきます。ご希望のときは、こちらからお返事ください。\n{確認ページ}",
			sms: "{店名}\n空席・回答期限{締切}\n{確認ページ}",
		},
		walk_in_ready: {
			subject: "【{店名}】お席のご用意ができました",
			lead: "お待たせしました。お席のご用意ができました。お店へお越しください。",
			sms: "{店名}\nお席のご用意ができました。店舗へお越しください。",
		},
		closure: {
			subject: "【{店名}】臨時休業のお知らせ（{日時}のご予約）",
			lead: "申し訳ございません。臨時休業のため、次のご予約をお受けできなくなりました。",
			sms: "{店名}\n申し訳ございません。臨時休業のため{日時}のご予約をお受けできません。\n{店の電話}",
		},
		payment_request: {
			subject: "【{店名}】お支払いのお手続きのお願い（{日時}のご予約）",
			lead: "ご予約について、お支払いのお手続きをお願いします。内容と金額は、こちらのページでご確認ください。\n{確認ページ}",
			sms: "{店名}\nご予約のお支払い手続きのお願い\n{確認ページ}",
		},
		fee_charged: {
			subject: "【{店名}】キャンセル料のお知らせ",
			lead: "ご予約のときにご同意いただいた規定により、キャンセル料 {金額} をお支払いいただきました。",
			sms: "{店名}\nご同意の規定により、キャンセル料{金額}をお支払いいただきました。\n{店の電話}",
		},
		thanks: {
			subject: "【{店名}】ご来店ありがとうございました",
			lead: "先日はご来店いただき、ありがとうございました。またのお越しをお待ちしております。",
			sms: "{店名}\nご来店ありがとうございました。またのお越しをお待ちしております。",
		},
	},
};

const EN: Phrases = {
	greeting: "Dear {お名前},",
	manage: "View, change or cancel your booking here:\n{確認ページ}",
	footer: "{店名}\n{店の電話}\n{店の住所}",
	kinds: {
		confirmed: {
			subject: "Your booking at {店名} is confirmed ({日時})",
			lead: "Thank you. Your booking is confirmed.",
			sms: "{店名}\nBooked {日時}\n{確認ページ}",
		},
		requested: {
			subject: "We received your request at {店名} (not confirmed yet)",
			lead: "We received your request. It is not confirmed yet. The restaurant will check and get back to you.",
			sms: "{店名}\nPending {日時}\n{確認ページ}",
		},
		changed: {
			subject: "Your booking at {店名} has changed ({日時})",
			lead: "Your booking has changed. Here are the new details.",
			sms: "{店名}\nChanged {日時}\n{確認ページ}",
		},
		cancelled: {
			subject: "Your booking at {店名} is cancelled ({日時})",
			lead: "The booking below has been cancelled. If you did not expect this, please contact the restaurant.",
			sms: "{店名}\nCancelled: {日時}, {人数}\n{店の電話}",
		},
		reminder: {
			subject: "See you soon at {店名} ({日時})",
			lead: "Your booking is coming up. We look forward to seeing you.",
			sms: "{店名}\nReminder {日時}\n{確認ページ}",
		},
		request_declined: {
			subject: "{店名} could not take your booking ({日時})",
			lead: "We are sorry. The restaurant could not take the booking below.",
			sms: "{店名}\nSorry, we cannot take {日時}, {人数}.\n{店の電話}",
		},
		waitlist_open: {
			subject: "A table opened up at {店名} ({日時})",
			lead: "A table you were waiting for is now available.\n{日時}, {人数}\n\nWe will hold it until {締切}. Please reply here if you would like it.\n{確認ページ}",
			sms: "{店名}\nA table is open. Reply by {締切}\n{確認ページ}",
		},
		walk_in_ready: {
			subject: "Your table at {店名} is ready",
			lead: "Thank you for waiting. Your table is ready. Please come to the restaurant.",
			sms: "{店名}\nYour table is ready.",
		},
		closure: {
			subject: "{店名} is closed on the day of your booking ({日時})",
			lead: "We are sorry. The restaurant has to close, and we cannot honour the booking below.",
			sms: "{店名}\nSorry, closed {日時}. Booking cancelled.\n{店の電話}",
		},
		payment_request: {
			subject: "Payment needed for your booking at {店名} ({日時})",
			lead: "There is a payment step to complete for your booking. See the details and the amount here.\n{確認ページ}",
			sms: "{店名}\nBooking payment due\n{確認ページ}",
		},
		fee_charged: {
			subject: "Cancellation fee from {店名}",
			lead: "Under the policy you agreed to when booking, a cancellation fee of {金額} has been charged.",
			sms: "{店名}\nCancellation fee charged: {金額}\n{店の電話}",
		},
		thanks: {
			subject: "Thank you for visiting {店名}",
			lead: "Thank you for dining with us. We hope to see you again.",
			sms: "{店名}\nThank you for dining with us.",
		},
	},
};

const ZH_HANT: Phrases = {
	greeting: "{お名前} 您好：",
	manage: "您可以在這裡確認、更改或取消訂位。\n{確認ページ}",
	footer: "{店名}\n{店の電話}\n{店の住所}",
	kinds: {
		confirmed: {
			subject: "【{店名}】訂位已確認（{日時}）",
			lead: "感謝您的訂位。已為您確認以下內容。",
			sms: "{店名}\n訂位成功{日時} {人数}\n{確認ページ}",
		},
		requested: {
			subject: "【{店名}】已收到您的訂位申請（尚未確認）",
			lead: "已收到您的訂位申請，目前尚未確認。餐廳確認後會再通知您。",
			sms: "{店名}\n訂位待確認{日時}\n{確認ページ}",
		},
		changed: {
			subject: "【{店名}】訂位內容已更改（{日時}）",
			lead: "您的訂位內容已更改如下。",
			sms: "{店名}\n訂位變更{日時} {人数}\n{確認ページ}",
		},
		cancelled: {
			subject: "【{店名}】訂位已取消（{日時}）",
			lead: "以下訂位已取消。如非您本人操作，請與餐廳聯絡。",
			sms: "{店名}\n{日時} {人数}的訂位已取消。\n{店の電話}",
		},
		reminder: {
			subject: "【{店名}】期待您的光臨（{日時}）",
			lead: "您的訂位日期即將到來，期待您的光臨。",
			sms: "{店名}\n訂位提醒{日時} {人数}\n{確認ページ}",
		},
		request_declined: {
			subject: "【{店名}】很抱歉，無法接受您的訂位（{日時}）",
			lead: "很抱歉，因座位安排，無法接受以下訂位申請。",
			sms: "{店名}\n很抱歉，無法接受{日時} {人数}的訂位。\n{店の電話}",
		},
		waitlist_open: {
			subject: "【{店名}】有空位了（{日時}）",
			lead: "您候補的座位現在有空位了。\n{日時} {人数}\n\n我們會為您保留到 {締切}。如需訂位，請由此回覆。\n{確認ページ}",
			sms: "{店名}\n有空位，{締切}前回覆\n{確認ページ}",
		},
		walk_in_ready: {
			subject: "【{店名}】您的座位已準備好",
			lead: "讓您久等了。您的座位已準備好，請前往餐廳。",
			sms: "{店名}\n您的座位已準備好，請前往餐廳。",
		},
		closure: {
			subject: "【{店名}】臨時休業通知（{日時} 的訂位）",
			lead: "很抱歉，因臨時休業，無法履行以下訂位。",
			sms: "{店名}\n很抱歉，因臨時休業，無法履行{日時}的訂位。\n{店の電話}",
		},
		payment_request: {
			subject: "【{店名}】請完成付款手續（{日時} 的訂位）",
			lead: "您的訂位尚有付款手續需要完成。內容與金額請見此頁。\n{確認ページ}",
			sms: "{店名}\n請完成訂位的付款手續\n{確認ページ}",
		},
		fee_charged: {
			subject: "【{店名}】取消費用通知",
			lead: "依您訂位時同意的規定，已收取取消費用 {金額}。",
			sms: "{店名}\n依您同意的規定，已收取取消費用{金額}。\n{店の電話}",
		},
		thanks: {
			subject: "【{店名}】感謝您的光臨",
			lead: "感謝您日前的光臨，期待再次為您服務。",
			sms: "{店名}\n感謝您的光臨，期待再次為您服務。",
		},
	},
};

const ZH_HANS: Phrases = {
	greeting: "{お名前} 您好：",
	manage: "您可以在这里确认、更改或取消预订。\n{確認ページ}",
	footer: "{店名}\n{店の電話}\n{店の住所}",
	kinds: {
		confirmed: {
			subject: "【{店名}】预订已确认（{日時}）",
			lead: "感谢您的预订。已为您确认以下内容。",
			sms: "{店名}\n预订成功{日時} {人数}\n{確認ページ}",
		},
		requested: {
			subject: "【{店名}】已收到您的预订申请（尚未确认）",
			lead: "已收到您的预订申请，目前尚未确认。餐厅确认后会再通知您。",
			sms: "{店名}\n预订待确认{日時}\n{確認ページ}",
		},
		changed: {
			subject: "【{店名}】预订内容已更改（{日時}）",
			lead: "您的预订内容已更改如下。",
			sms: "{店名}\n预订变更{日時} {人数}\n{確認ページ}",
		},
		cancelled: {
			subject: "【{店名}】预订已取消（{日時}）",
			lead: "以下预订已取消。如非您本人操作，请与餐厅联系。",
			sms: "{店名}\n{日時} {人数}的预订已取消。\n{店の電話}",
		},
		reminder: {
			subject: "【{店名}】期待您的光临（{日時}）",
			lead: "您的预订日期即将到来，期待您的光临。",
			sms: "{店名}\n预订提醒{日時} {人数}\n{確認ページ}",
		},
		request_declined: {
			subject: "【{店名}】很抱歉，无法接受您的预订（{日時}）",
			lead: "很抱歉，因座位安排，无法接受以下预订申请。",
			sms: "{店名}\n很抱歉，无法接受{日時} {人数}的预订。\n{店の電話}",
		},
		waitlist_open: {
			subject: "【{店名}】有空位了（{日時}）",
			lead: "您候补的座位现在有空位了。\n{日時} {人数}\n\n我们会为您保留到 {締切}。如需预订，请由此回复。\n{確認ページ}",
			sms: "{店名}\n有空位，{締切}前回复\n{確認ページ}",
		},
		walk_in_ready: {
			subject: "【{店名}】您的座位已准备好",
			lead: "让您久等了。您的座位已准备好，请前往餐厅。",
			sms: "{店名}\n您的座位已准备好，请前往餐厅。",
		},
		closure: {
			subject: "【{店名}】临时休业通知（{日時} 的预订）",
			lead: "很抱歉，因临时休业，无法履行以下预订。",
			sms: "{店名}\n很抱歉，因临时休业，无法履行{日時}的预订。\n{店の電話}",
		},
		payment_request: {
			subject: "【{店名}】请完成付款手续（{日時} 的预订）",
			lead: "您的预订尚有付款手续需要完成。内容与金额请见此页。\n{確認ページ}",
			sms: "{店名}\n请完成预订的付款手续\n{確認ページ}",
		},
		fee_charged: {
			subject: "【{店名}】取消费用通知",
			lead: "依您预订时同意的规定，已收取取消费用 {金額}。",
			sms: "{店名}\n依您同意的规定，已收取取消费用{金額}。\n{店の電話}",
		},
		thanks: {
			subject: "【{店名}】感谢您的光临",
			lead: "感谢您日前的光临，期待再次为您服务。",
			sms: "{店名}\n感谢您的光临，期待再次为您服务。",
		},
	},
};

const KO: Phrases = {
	greeting: "{お名前} 님, 안녕하세요.",
	manage: "예약 확인·변경·취소는 여기에서 할 수 있습니다.\n{確認ページ}",
	footer: "{店名}\n{店の電話}\n{店の住所}",
	kinds: {
		confirmed: {
			subject: "[{店名}] 예약이 확정되었습니다 ({日時})",
			lead: "예약해 주셔서 감사합니다. 아래 내용으로 확정되었습니다.",
			sms: "{店名}\n예약확정{日時} {人数}\n{確認ページ}",
		},
		requested: {
			subject: "[{店名}] 예약 요청을 받았습니다 (아직 확정되지 않았습니다)",
			lead: "예약 요청을 받았습니다. 아직 확정되지 않았으며, 매장에서 확인한 뒤 다시 알려 드립니다.",
			sms: "{店名}\n예약 승인대기{日時}\n{確認ページ}",
		},
		changed: {
			subject: "[{店名}] 예약 내용이 변경되었습니다 ({日時})",
			lead: "예약 내용이 아래와 같이 변경되었습니다.",
			sms: "{店名}\n예약변경{日時} {人数}\n{確認ページ}",
		},
		cancelled: {
			subject: "[{店名}] 예약이 취소되었습니다 ({日時})",
			lead: "아래 예약이 취소되었습니다. 직접 취소하지 않으셨다면 매장에 문의해 주세요.",
			sms: "{店名}\n{日時} {人数} 예약이 취소되었습니다.\n{店の電話}",
		},
		reminder: {
			subject: "[{店名}] 방문을 기다리고 있습니다 ({日時})",
			lead: "예약일이 다가왔습니다. 조심히 오세요.",
			sms: "{店名}\n방문확인{日時} {人数}\n{確認ページ}",
		},
		request_declined: {
			subject: "[{店名}] 예약을 받을 수 없었습니다 ({日時})",
			lead: "죄송합니다. 좌석 사정으로 아래 예약을 받을 수 없었습니다.",
			sms: "{店名}\n죄송합니다. {日時} {人数} 예약을 받을 수 없었습니다.\n{店の電話}",
		},
		waitlist_open: {
			subject: "[{店名}] 자리가 났습니다 ({日時})",
			lead: "기다리시던 자리가 났습니다.\n{日時} {人数}\n\n{締切}까지 자리를 잡아 두겠습니다. 원하시면 여기에서 답해 주세요.\n{確認ページ}",
			sms: "{店名}\n빈자리·회신기한{締切}\n{確認ページ}",
		},
		walk_in_ready: {
			subject: "[{店名}] 자리가 준비되었습니다",
			lead: "기다려 주셔서 감사합니다. 자리가 준비되었습니다. 매장으로 와 주세요.",
			sms: "{店名}\n자리가 준비되었습니다. 매장으로 와 주세요.",
		},
		closure: {
			subject: "[{店名}] 임시 휴업 안내 ({日時} 예약)",
			lead: "죄송합니다. 임시 휴업으로 아래 예약을 지킬 수 없게 되었습니다.",
			sms: "{店名}\n죄송합니다. 임시 휴업으로 {日時} 예약을 받을 수 없습니다.\n{店の電話}",
		},
		payment_request: {
			subject: "[{店名}] 결제 절차를 완료해 주세요 ({日時} 예약)",
			lead: "예약과 관련하여 완료하실 결제 절차가 있습니다. 내용과 금액은 여기에서 확인해 주세요.\n{確認ページ}",
			sms: "{店名}\n예약 결제를 완료해 주세요\n{確認ページ}",
		},
		fee_charged: {
			subject: "[{店名}] 취소 수수료 안내",
			lead: "예약 시 동의하신 규정에 따라 취소 수수료 {金額}이(가) 결제되었습니다.",
			sms: "{店名}\n동의하신 규정에 따라 취소 수수료 {金額}이(가) 결제되었습니다.\n{店の電話}",
		},
		thanks: {
			subject: "[{店名}] 방문해 주셔서 감사합니다",
			lead: "방문해 주셔서 감사합니다. 다시 뵙기를 기다리겠습니다.",
			sms: "{店名}\n방문해 주셔서 감사합니다. 다시 뵙기를 기다리겠습니다.",
		},
	},
};

const PHRASES: Readonly<Record<MessageLanguage, Phrases>> = {
	ja: JA,
	en: EN,
	"zh-Hant": ZH_HANT,
	"zh-Hans": ZH_HANS,
	ko: KO,
};

/**
 * 日本語の SMS で、店舗名が長く、日時と URL を短くしても 1 通に収まらないときに使う文。
 * 用件（確定・変更・未確定など）は、短くしても残す。ここに無い種類は、既定の文のままで収まる
 */
const JA_SHORT_SMS: Partial<Record<MessageKind, string>> = {
	confirmed: "{店名}\n確定{日時} {人数}\n{確認ページ}",
	requested: "{店名}\n予約未確定{日時}\n{確認ページ}",
	changed: "{店名}\n変更{日時} {人数}\n{確認ページ}",
	reminder: "{店名}\n来店{日時} {人数}\n{確認ページ}",
	request_declined: "{店名}\n{日時} {人数}のご予約はお受けできませんでした。\n{店の電話}",
	waitlist_open: "{店名}\n空席・期限{締切}\n{確認ページ}",
	closure: "{店名}\n臨時休業のため{日時}のご予約をお受けできません。\n{店の電話}",
	fee_charged: "{店名}\n規定により、キャンセル料{金額}をお支払いいただきました。\n{店の電話}",
};
export const shortSms = (kind: MessageKind): string => JA_SHORT_SMS[kind] ?? JA.kinds[kind].sms;

export function defaultText(kind: MessageKind, channel: MessageChannel, language: MessageLanguage): MessageText {
	const phrases = PHRASES[language];
	const line = phrases.kinds[kind];
	if (channel === "sms") return { subject: null, body: line.sms };
	const blocks = [
		phrases.greeting,
		line.lead,
		HAS_NO_DETAILS.has(kind) ? null : "{予約の内容}",
		HAS_LINK.has(kind) ? phrases.manage : null,
		phrases.footer,
	];
	return { subject: line.subject, body: blocks.filter((block) => block !== null).join("\n\n") };
}
