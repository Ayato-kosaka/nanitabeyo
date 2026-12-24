import * as FileSystem from "expo-file-system/legacy";
import * as Sharing from "expo-sharing";
import { Platform } from "react-native";
import { googleCalendarUrl, toIcs, type CalendarEntry } from "@shared/domain/guestBooking";
import { openExternalUrl } from "@/lib/openExternalUrl";

/**
 * 端末のカレンダーに足す。
 *
 * 【設計】カレンダーの読み書きの許可は求めない（予約 1 件のために、予定を全部見せる許可は釣り合わない）。
 * iOS は .ics を渡すと «カレンダーに追加» が出る。Android は Google カレンダーの «予定の下書き» を開く。
 */
export async function addToCalendar(entry: CalendarEntry, fileName: string): Promise<void> {
	if (Platform.OS === "android") {
		await openExternalUrl(googleCalendarUrl(entry));
		return;
	}
	const ics = toIcs(entry, Date.now());
	if (Platform.OS === "web") {
		const url = URL.createObjectURL(new Blob([ics], { type: "text/calendar;charset=utf-8" }));
		const link = document.createElement("a");
		link.href = url;
		link.download = fileName;
		link.click();
		setTimeout(() => URL.revokeObjectURL(url), 10_000);
		return;
	}
	const uri = `${FileSystem.cacheDirectory}${fileName}`;
	await FileSystem.writeAsStringAsync(uri, ics);
	await Sharing.shareAsync(uri, { UTI: "com.apple.ical.ics", mimeType: "text/calendar" });
}
