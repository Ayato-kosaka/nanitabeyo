import {
	messageVars,
	type MessageChannel,
	type MessageKind,
	type MessageLanguage,
	type MessageVars,
} from "@shared/domain/messaging";
import type { MessageSettings } from "@shared/contracts/messaging";
import { addDays, toInstant } from "@shared/domain/serviceDate";

const NAMES: Record<MessageLanguage, string> = {
	ja: "見本 花子",
	en: "Hana Sample",
	"zh-Hant": "見本 花子",
	"zh-Hans": "见本 花子",
	ko: "미혼 하나코",
};
const COURSES: Record<MessageLanguage, string> = {
	ja: "おまかせコース",
	en: "Chef's choice course",
	"zh-Hant": "主廚推薦套餐",
	"zh-Hans": "主厨推荐套餐",
	ko: "셰프 추천 코스",
};
const START_MINUTE = 19 * 60;

/** 見本の予約: 明日の 19:00、4 名、コースつき */
export function sampleVars(
	kind: MessageKind,
	language: MessageLanguage,
	channel: MessageChannel,
	{ store, sampleUrl }: Pick<MessageSettings, "store" | "sampleUrl">,
	{ timeZone, today }: { timeZone: string; today: string },
): MessageVars {
	const startMs = toInstant(addDays(today, 1), START_MINUTE, timeZone).getTime();
	return messageVars(
		{
			guestName: NAMES[language],
			storeName: store.name,
			storePhone: store.phone,
			storeAddress: store.address,
			timeZone,
			startMs,
			partySize: 4,
			courseNames: kind === "waitlist_open" || kind === "walk_in_ready" ? [] : [COURSES[language]],
			code: "7K2M9P",
			// 実際の通知と同じ長さの URL。SMS の文字数と通数を、実際と一致させる
			url: sampleUrl ?? `${location.origin}/m/…`,
			deadlineMs: startMs - 60 * 60_000,
		},
		language,
		channel,
	);
}
