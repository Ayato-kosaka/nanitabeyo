import type { VoiceSettings } from "@shared/contracts/voice";
import { voiceSettingsInput } from "@shared/contracts/voice";
import { describe, expect, it } from "vitest";
import { errorsOf, toDraft, toInput } from "./settings-draft";

const saved: VoiceSettings = {
	lockNo: 3,
	isAnswering: false,
	confirmMode: "auto",
	greetingName: null,
	greetingExtra: "本日は混み合っております。",
	maxParty: 6,
	ask: { children: "ask", seat: "skip", course: "skip", allergies: "ask" },
	allowChange: true,
	allowCancel: false,
	transferPhoneE164: "+819000001234",
	transferHours: [{ daysOfWeek: [1, 2], startMinute: 600, endMinute: 1320 }],
	facts: [{ keywords: ["持ち込み", "ケーキ"], answer: "ケーキはお持ち込みいただけます。" }],
	transcriptDays: 90,
	voiceName: null,
	speakingRate: "normal",
	storeName: "見本食堂",
	isPractice: true,
	reception: "open",
	webMaxParty: 8,
	phone: null,
	pageFacts: [],
};

describe("電話の AI の設定の控え", () => {
	it("触らずに送ると、保存されている値のまま届く", () => {
		const input = toInput(toDraft(saved));
		expect(saved).toMatchObject(input);
		expect(voiceSettingsInput.parse(input)).toEqual(input);
	});

	it("言葉は「、」でも改行でも区切れ、空と重なりは消える", () => {
		const draft = toDraft(saved);
		draft.facts = [{ key: "a", keywords: "駐車場、車,車\n ", answer: " ございません。 " }];
		expect(toInput(draft).facts).toEqual([{ keywords: ["駐車場", "車"], answer: "ございません。" }]);
	});

	it("直す所を数える。つなぎ先の番号は、空なら間違いにしない", () => {
		const draft = toDraft(saved);
		expect(errorsOf({ ...draft, transferPhone: "" }).count).toBe(0);
		const errors = errorsOf({
			...draft,
			transferPhone: "1234",
			transferHours: [{ key: "h", daysOfWeek: [], startMinute: 600, endMinute: 1320 }],
			facts: [{ key: "f", keywords: "", answer: "はい" }],
		});
		expect(errors).toMatchObject({ transferPhone: true, count: 3 });
		expect([...errors.hours, ...errors.facts]).toEqual(["h", "f"]);
	});
});
