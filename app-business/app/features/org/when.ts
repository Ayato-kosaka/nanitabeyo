import { toServiceTime } from "@shared/domain/serviceDate";
import { useLocale } from "../../lib/i18n";
import { formatDate, formatDateShort, formatTime, joinDateTime } from "../../lib/time";

const DEFAULT_TIME_ZONE = "Asia/Tokyo";
/** 会社の画面で日付を出すときの時計。店ごとの画面では、その店のものを渡す */
export const timeZoneOf = (stores: readonly { timeZone: string }[]) => stores[0]?.timeZone ?? DEFAULT_TIME_ZONE;

/** 暦の日（24 時で切る）。営業日ではないので、深夜のログインも 「その日」 に出す */
export const dateOf = (iso: string, timeZone: string) => toServiceTime(new Date(iso), timeZone, 24).serviceDate;
export const clockOf = (iso: string, timeZone: string) => formatTime(Date.parse(iso), timeZone, 24);

export function useWhen(timeZone: string) {
	const locale = useLocale();
	return {
		/** 12月24日（木） */
		date: (iso: string) => formatDate(dateOf(iso, timeZone), locale),
		/** 12/24（木） */
		short: (iso: string) => formatDateShort(dateOf(iso, timeZone), locale),
		/** 12/24（木） 19:05 */
		dateTime: (iso: string) => joinDateTime(formatDateShort(dateOf(iso, timeZone), locale), clockOf(iso, timeZone)),
		clock: (iso: string) => clockOf(iso, timeZone),
	};
}

const STALE_MS = 90 * 86_400_000;
/** 90 日使っていないアカウントは、退職した人のものが残っている可能性がある */
export const isStale = (lastActiveAt: string | null, now = Date.now()) =>
	lastActiveAt !== null && now - Date.parse(lastActiveAt) > STALE_MS;
