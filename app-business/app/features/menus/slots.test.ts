import { describe, expect, it } from "vitest";
import { menuMessages } from "./messages";
import { SLOT_CHOICES, SLOT_KEYS, slotChoiceOf } from "./slots";
import { slotsText } from "./text";

const t = (key: keyof (typeof menuMessages)["ja"]) => menuMessages.ja[key];

describe("提供の時間帯", () => {
	it("選択肢と設定の値が 1 対 1 で対応する", () => {
		expect(SLOT_KEYS.map((key) => slotChoiceOf(SLOT_CHOICES[key]))).toEqual(SLOT_KEYS);
	});
	it("ランチとディナーの両方を指定した料理を «終日» と表示しない", () => {
		expect(slotsText(["dinner", "lunch"], t)).toBe("ランチ・ディナー");
		expect(slotsText([], t)).toBe("終日");
	});
});
