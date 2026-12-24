import { toServiceTime } from "@shared/domain/serviceDate";

/** 店の «今日»。端末の時計の地域ではなく、店の時刻と営業日の切り替わりで決める */
export const storeToday = (timeZone: string, dayEndHour: number) =>
	toServiceTime(new Date(), timeZone, dayEndHour).serviceDate;
/** 記録の時刻を、店の時刻の日付で読む */
export const dateOf = (iso: string, timeZone: string) => toServiceTime(new Date(iso), timeZone, 24).serviceDate;
