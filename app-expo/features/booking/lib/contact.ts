import { DIAL_CODES, type DialRegion } from "@shared/domain/guestBooking";
import { getLocales } from "expo-localization";

/** 電話の国番号の最初の値。端末の地域から。分からなければ日本 */
export const deviceRegion = (): DialRegion =>
	DIAL_CODES.find(({ region }) => region === getLocales()[0]?.regionCode)?.region ?? "JP";

/** API の言語は «ja» «en» «zh-Hans» の形。アプリのロケール（ja-JP）から作る */
export const languageOf = (locale: string): string => {
	const [language, region] = locale.split("-");
	if (language !== "zh") return language || "ja";
	return ["TW", "HK", "MO", "Hant"].includes(region ?? "") ? "zh-Hant" : "zh-Hans";
};
