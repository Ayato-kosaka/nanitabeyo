import type { TimeSlot } from "@shared/utils/timeSlot";
import { defineMessages } from "../../../lib/i18n";

export const impactMessages = defineMessages({
	hidden: "{when}は、時間帯を指定した検索に表示されなくなります。",
	shown: "{when}の検索に、新しく表示されます。",
	receptionMoves: "ネット予約の受付時間も、営業時間に合わせて変わります。",
	receptionStays: "ネット予約の受付時間は変わりません。必要に応じて「ネット予約の受付時間」も変更してください。",
	holiday_as_weekday: "祝日も、曜日どおりの時間で表示し、予約を受け付けます。",
	holiday_as_sunday: "祝日は、日曜と同じ時間で表示し、予約を受け付けます。",
	holiday_closed: "祝日は、店舗ページに休業と表示し、ネット予約を受け付けません。",
	outside: "営業時間外になる予約が{n}組あります。予約は取り消されないため、保存後に店舗からご連絡ください。",

	webOff: "ネット予約の受付を停止します。受付済みの予約は変わりません。",
	webOn: "予約ページと、「なに食べよ」の店舗ページから予約できるようになります。",
	toRequest: "今後のネット予約は、店舗が承認するまで確定しません。",
	toInstant: "今後のネット予約は、空席があれば自動で確定します。",
	fewerPeople: "{n}名以上のお客様には、電話での相談をご案内します。",
	noSmallParty: "{n}名以下のお客様は、ネットで予約できなくなります。",
	shorterWindow: "{n}日より先の日付は、ネットで予約できなくなります。",
	changeDeadline: "変更とキャンセルの期限は、受付済みの予約にも適用されます。",
	stay: "滞在時間と片付けの時間は、今後登録する予約に適用されます。登録済みの予約の時刻は変わりません。",
	shortStayOn: "満席の時刻でも、短い滞在時間で入る席があれば、お客様に案内します。",
	shortStayOff: "満席の時刻に、短い滞在時間を案内しなくなります。",
	freezeEarlier: "席割りの確定が早くなり、確定後に受ける予約では、登録済みの予約の席を自動で移動しません。",
	freezeLater: "席割りの確定が遅くなり、確定までの間は、登録済みの予約の席が自動で変わることがあります。",
	waitlistOff: "満席のときに、キャンセル待ちを登録できなくなります。",

	webSeats: "ネット予約に使う席が、{before}席から{after}席に変わります。",
	largestParty: "1組で案内できる最大の人数が、{before}名から{after}名に変わります。",
	typeHidden: "席の種類「{names}」を、ネット予約で選択できなくなります。",
	reservedTables: "今後の予約がある卓（{names}）の条件を変更します。登録済みの予約の席は変わりません。",
});
export const impactTitles = defineMessages({
	title: "変更による影響",
	none: "お客様への表示と予約に、影響はありません。",
	confirmTitle: "変更による影響を確認してください",
	save: "この内容で保存する",
	back: "変更に戻る",
	reservations: "営業時間外になる予約",
	contact: "保存しました。次の予約のお客様にご連絡ください。予約を開くと、日時の変更かキャンセルができます。",
	close: "閉じる",
	more: "ほか{n}組",
	noName: "お名前なし",
	party: "{n}名",
	phoneTail: "電話の末尾 {tail}",
});
/** 一般向けの検索の時間帯の呼び方 */
export const slotMessages = defineMessages<TimeSlot>({
	morning: "朝（5:00〜10:00）",
	lunch: "昼（10:00〜15:00）",
	dinner: "夜（15:00〜22:00）",
	late_night: "深夜（22:00〜翌5:00）",
});
