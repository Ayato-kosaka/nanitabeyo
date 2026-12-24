import { guestClock } from "./guestBooking";
import { toServiceTime } from "./serviceDate";

/**
 * #2194 一般向けアプリに出す、予約の通知の文（プッシュ通知と «お知らせ» の一覧）。
 *
 * 【設計】
 * - API（プッシュ）と app-expo（一覧）が同じ文を出すため、locales/*.json ではなくここに置く
 * - お名前・電話番号・ご要望を入れない。端末のロック画面に出て、配信の会社も通る
 * - 言語はアプリの画面の 8 言語。メールと SMS の文（messaging/）は店が書き換えられるので分けてある
 */
export const NOTICE_LANGUAGES = ["ja", "en", "es", "fr", "ko", "zh", "hi", "ar"] as const;
export type NoticeLanguage = (typeof NOTICE_LANGUAGES)[number];

/** `notifications.action_type`。来店後のお願い以外は、客への連絡（MessageKind）と同じ名前 */
export const GUEST_NOTICE_KINDS = [
	"confirmed",
	"changed",
	"cancelled",
	"closure",
	"request_declined",
	"reminder",
	"payment_request",
	"fee_charged",
	"waitlist_open",
	"visit_followup",
] as const;
export type GuestNoticeKind = (typeof GUEST_NOTICE_KINDS)[number];
export const isGuestNoticeKind = (value: string): value is GuestNoticeKind =>
	(GUEST_NOTICE_KINDS as readonly string[]).includes(value);

/** `notifications.target_table` */
export const RESERVATION_NOTICE = "booking_reservations";
export const WAITLIST_NOTICE = "booking_waitlist";

/** 前日の確認に付ける、返事のボタン（端末に登録する組の名前と、押されたボタンの名前） */
export const REMINDER_CATEGORY = "booking_reminder";
export const REMINDER_REPLIES = ["visit", "cancel"] as const;
export type ReminderReply = (typeof REMINDER_REPLIES)[number];

/** プッシュ通知に付ける data。タップしたときに開く画面を決める */
export type GuestNoticeData = {
	type: "booking";
	kind: GuestNoticeKind;
	/** 空席待ちの通知には無い */
	reservationId: string | null;
	restaurantId: string | null;
};

export type GuestNoticeFacts = {
	startMs: number;
	timeZone: string;
	partySize: number;
	/** 空席待ちの返事の期限 */
	deadlineMs?: number | null;
};

type Phrases = {
	people: (count: number) => string;
	nextDay: (clock: string) => string;
	kinds: Readonly<Record<GuestNoticeKind, string>>;
};

const PHRASES: Readonly<Record<NoticeLanguage, Phrases>> = {
	ja: {
		people: (n) => `${n}名`,
		nextDay: (clock) => `翌${clock}`,
		kinds: {
			confirmed: "{when} {people}の予約が確定しました。",
			changed: "予約の内容が変更されました。変更後の内容は、{when} {people}です。",
			cancelled: "{when} {people}の予約がキャンセルされました。",
			closure: "臨時休業のため、{when} {people}の予約をお受けできなくなりました。",
			request_declined: "お店の都合により、{when} {people}の予約をお受けできませんでした。",
			reminder: "{when} {people}の予約があります。ご来店の予定をお知らせください。",
			payment_request: "{when} {people}の予約について、お支払いの手続きをお願いします。",
			fee_charged: "{when} {people}の予約について、キャンセル料をお支払いいただきました。",
			waitlist_open: "{date} {people}のお席が空きました。{deadline}までにお返事ください。",
			visit_followup: "ご来店ありがとうございました。お料理の写真や感想を投稿できます。",
		},
	},
	en: {
		people: (n) => (n === 1 ? "1 person" : `${n} people`),
		nextDay: (clock) => `${clock} (next day)`,
		kinds: {
			confirmed: "Your booking for {when}, {people}, is confirmed.",
			changed: "Your booking has changed. It is now {when}, {people}.",
			cancelled: "Your booking for {when}, {people}, has been cancelled.",
			closure: "The restaurant has to close, so your booking for {when}, {people}, cannot go ahead.",
			request_declined: "The restaurant couldn't take your booking for {when}, {people}.",
			reminder: "You have a booking for {when}, {people}. Please let the restaurant know if you are coming.",
			payment_request: "There is a payment step to complete for your booking on {when}, {people}.",
			fee_charged: "A cancellation fee was charged for your booking on {when}, {people}.",
			waitlist_open: "A table for {people} opened up on {date}. Please reply by {deadline}.",
			visit_followup: "Thank you for your visit. You can post photos and thoughts about your meal.",
		},
	},
	es: {
		people: (n) => (n === 1 ? "1 persona" : `${n} personas`),
		nextDay: (clock) => `${clock} (día siguiente)`,
		kinds: {
			confirmed: "Tu reserva para el {when}, {people}, está confirmada.",
			changed: "Tu reserva ha cambiado. Ahora es el {when}, {people}.",
			cancelled: "Tu reserva para el {when}, {people}, se ha cancelado.",
			closure: "El restaurante tiene que cerrar y no podrá atender tu reserva del {when}, {people}.",
			request_declined: "El restaurante no ha podido aceptar tu reserva para el {when}, {people}.",
			reminder: "Tienes una reserva el {when}, {people}. Indica al restaurante si vas a asistir.",
			payment_request: "Falta completar el pago de tu reserva del {when}, {people}.",
			fee_charged: "Se ha cobrado el cargo por cancelación de tu reserva del {when}, {people}.",
			waitlist_open: "Hay una mesa libre para {people} el {date}. Responde antes del {deadline}.",
			visit_followup: "Gracias por tu visita. Puedes publicar fotos y comentarios sobre la comida.",
		},
	},
	fr: {
		people: (n) => (n === 1 ? "1 personne" : `${n} personnes`),
		nextDay: (clock) => `${clock} (lendemain)`,
		kinds: {
			confirmed: "Votre réservation du {when}, {people}, est confirmée.",
			changed: "Votre réservation a été modifiée. Elle est maintenant prévue le {when}, {people}.",
			cancelled: "Votre réservation du {when}, {people}, a été annulée.",
			closure: "Le restaurant doit fermer et ne pourra pas honorer votre réservation du {when}, {people}.",
			request_declined: "Le restaurant n’a pas pu accepter votre réservation du {when}, {people}.",
			reminder: "Vous avez une réservation le {when}, {people}. Merci d’indiquer au restaurant si vous venez.",
			payment_request: "Une étape de paiement reste à terminer pour votre réservation du {when}, {people}.",
			fee_charged: "Des frais d’annulation ont été prélevés pour votre réservation du {when}, {people}.",
			waitlist_open: "Une table pour {people} s’est libérée le {date}. Merci de répondre avant {deadline}.",
			visit_followup: "Merci de votre visite. Vous pouvez publier des photos et un avis sur votre repas.",
		},
	},
	ko: {
		people: (n) => `${n}명`,
		nextDay: (clock) => `다음 날 ${clock}`,
		kinds: {
			confirmed: "{when} {people} 예약이 확정되었습니다.",
			changed: "예약 내용이 변경되었습니다. 변경된 내용은 {when} {people}입니다.",
			cancelled: "{when} {people} 예약이 취소되었습니다.",
			closure: "임시 휴업으로 {when} {people} 예약을 받을 수 없게 되었습니다.",
			request_declined: "매장 사정으로 {when} {people} 예약을 받지 못했습니다.",
			reminder: "{when} {people} 예약이 있습니다. 방문 여부를 알려 주세요.",
			payment_request: "{when} {people} 예약의 결제 절차를 완료해 주세요.",
			fee_charged: "{when} {people} 예약의 취소 수수료가 결제되었습니다.",
			waitlist_open: "{date} {people} 자리가 났습니다. {deadline}까지 답변해 주세요.",
			visit_followup: "방문해 주셔서 감사합니다. 음식 사진과 후기를 올릴 수 있습니다.",
		},
	},
	zh: {
		people: (n) => `${n} 位`,
		nextDay: (clock) => `次日 ${clock}`,
		kinds: {
			confirmed: "{when}（{people}）的预订已确认。",
			changed: "预订内容已更改。更改后为 {when}（{people}）。",
			cancelled: "{when}（{people}）的预订已取消。",
			closure: "餐厅临时休业，无法接待您 {when}（{people}）的预订。",
			request_declined: "因餐厅原因，无法接受您 {when}（{people}）的预订。",
			reminder: "您预订了 {when}（{people}）。请告知餐厅您是否到店。",
			payment_request: "请完成 {when}（{people}）预订的付款手续。",
			fee_charged: "已收取 {when}（{people}）预订的取消费用。",
			waitlist_open: "{date}（{people}）有空位了。请于 {deadline} 前回复。",
			visit_followup: "感谢您的光临。您可以发布菜品照片和用餐感想。",
		},
	},
	hi: {
		people: (n) => (n === 1 ? "1 व्यक्ति" : `${n} लोग`),
		nextDay: (clock) => `${clock} (अगले दिन)`,
		kinds: {
			confirmed: "{when}, {people} की बुकिंग पक्की हो गई है।",
			changed: "आपकी बुकिंग बदल गई है। नई जानकारी: {when}, {people}।",
			cancelled: "{when}, {people} की बुकिंग रद्द हो गई है।",
			closure: "रेस्तरां को बंद रखना पड़ रहा है, इसलिए {when}, {people} की बुकिंग नहीं हो पाएगी।",
			request_declined: "रेस्तरां {when}, {people} की बुकिंग नहीं ले सका।",
			reminder: "{when}, {people} की आपकी बुकिंग है। कृपया रेस्तरां को बताएं कि आप आ रहे हैं या नहीं।",
			payment_request: "{when}, {people} की बुकिंग का भुगतान पूरा करना बाकी है।",
			fee_charged: "{when}, {people} की बुकिंग का रद्दीकरण शुल्क लिया गया है।",
			waitlist_open: "{date} को {people} के लिए टेबल खाली हुई है। कृपया {deadline} तक जवाब दें।",
			visit_followup: "आने के लिए धन्यवाद। आप खाने की तस्वीरें और अपनी राय पोस्ट कर सकते हैं।",
		},
	},
	ar: {
		people: (n) => (n === 1 ? "شخص واحد" : n === 2 ? "شخصان" : n <= 10 ? `${n} أشخاص` : `${n} شخصًا`),
		nextDay: (clock) => `${clock} (اليوم التالي)`,
		kinds: {
			confirmed: "تم تأكيد حجزك: {when}، {people}.",
			changed: "تم تغيير حجزك. الموعد الجديد: {when}، {people}.",
			cancelled: "تم إلغاء الحجز: {when}، {people}.",
			closure: "سيُغلق المطعم مؤقتًا، ولا يمكن إتمام الحجز: {when}، {people}.",
			request_declined: "لم يتمكن المطعم من قبول الحجز: {when}، {people}.",
			reminder: "لديك حجز: {when}، {people}. يُرجى إبلاغ المطعم إن كنت ستحضر.",
			payment_request: "يُرجى إكمال خطوة الدفع لحجزك: {when}، {people}.",
			fee_charged: "تم تحصيل رسوم الإلغاء عن الحجز: {when}، {people}.",
			waitlist_open: "توفرت طاولة يوم {date}، {people}. يُرجى الرد قبل {deadline}.",
			visit_followup: "شكرًا لزيارتك. يمكنك نشر صور الأطباق ورأيك فيها.",
		},
	},
};

/** ja-JP → ja。アプリに無い言語は英語（アプリの画面と同じ決まり） */
export function noticeLanguageOf(locale: string | null | undefined): NoticeLanguage {
	const primary = locale?.split("-")[0].toLowerCase();
	return NOTICE_LANGUAGES.find((language) => language === primary) ?? "en";
}

/** 予約の日時。25 時台は、その営業日の «翌1:30»（アプリの予約の画面と同じ書き方） */
function timeText(ms: number, timeZone: string, language: NoticeLanguage) {
	const { serviceDate, minute } = toServiceTime(new Date(ms), timeZone, 29);
	const { clock, isNextDay } = guestClock(minute);
	// アラビア語は、指定しないとヒジュラ暦とアラビア文字の数字になる
	const date = new Intl.DateTimeFormat(`${language}-u-ca-gregory-nu-latn`, {
		month: "short",
		day: "numeric",
		weekday: "short",
		timeZone: "UTC",
	}).format(Date.parse(`${serviceDate}T00:00:00Z`));
	return { date, when: `${date} ${isNextDay ? PHRASES[language].nextDay(clock) : clock}` };
}

export function guestNoticeText(kind: GuestNoticeKind, facts: GuestNoticeFacts, language: NoticeLanguage): string {
	const { people, kinds } = PHRASES[language];
	const { date, when } = timeText(facts.startMs, facts.timeZone, language);
	const values: Record<string, string> = {
		date,
		when,
		people: people(facts.partySize),
		deadline: facts.deadlineMs ? timeText(facts.deadlineMs, facts.timeZone, language).when : when,
	};
	return kinds[kind].replace(/\{(\w+)\}/g, (_, key: string) => values[key]);
}
