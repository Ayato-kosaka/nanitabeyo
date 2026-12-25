import { describe, expect, it } from "vitest";
import { beforeOpenText, keepShort, shortStaysOf } from "./before";
import { receptionMessages } from "./messages";

describe("席割りに関わる設定の値（#2298）", () => {
	const t = (key: string, params: Record<string, string | number> = {}) =>
		receptionMessages.ja[key as "freezeAtOpen"].replace(/\{(\w+)\}/g, (_, name: string) => String(params[name]));
	it("確定する時刻を、開店を基準に示す", () => {
		expect([0, 30, 90, 120, 1440].map((n) => beforeOpenText(n, t))).toEqual([
			"開店の時刻",
			"開店の30分前",
			"開店の90分前",
			"開店の2時間前",
			"開店の1日前",
		]);
	});
	it("満席時の滞在時間は、通常の滞在時間より短いものだけを選択でき、逆転したら外す", () => {
		expect(shortStaysOf(90)).toEqual([30, 45, 60, 75]);
		expect(keepShort(90, 120)).toBe(90);
		expect(keepShort(90, 90)).toBeNull();
		expect(keepShort(null, 120)).toBeNull();
	});
});
