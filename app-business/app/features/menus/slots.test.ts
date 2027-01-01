import { describe, expect, it } from "vitest";
import { menuMessages } from "./messages";
import { SERVE_CHOICES } from "./serving";
import { SLOT_CHOICES, slotChoiceOf } from "./slots";
import { slotsText } from "./text";

const t = (key: keyof (typeof menuMessages)["ja"]) => menuMessages.ja[key];

describe("提供の時間帯", () => {
	it("選択肢と設定の値が 1 対 1 で対応する", () => {
		expect(SERVE_CHOICES.map((key) => slotChoiceOf(SLOT_CHOICES[key]))).toEqual(SERVE_CHOICES);
	});
	it("ランチとディナーの両方を指定した料理を «終日» と表示しない", () => {
		expect(slotsText(["dinner", "lunch"], t)).toBe("ランチとディナー");
		expect(slotsText([], t)).toBe("終日");
	});
	it("一方の時間帯だけに提供する料理は、もう一方に提供しないことが分かる名前にする", () => {
		expect(slotsText(["lunch"], t)).toBe("ランチのみ");
		expect(slotsText(["dinner"], t)).toBe("ディナーのみ");
	});
});
