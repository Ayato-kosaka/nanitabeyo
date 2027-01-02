import { describe, expect, it } from "vitest";
import { defineMessages, format } from "./i18n";

describe("format", () => {
	const messages = defineMessages({ used: "利用済み {n}組", code: "予約番号 {code}" }, { used: "{n} used" });

	it("件数や人数は 3 桁ごとに区切る", () => {
		expect(format(messages, "ja", "used", { n: 1310 })).toBe("利用済み 1,310組");
		expect(format(messages, "en", "used", { n: 1310 })).toBe("1,310 used");
		expect(format(messages, "ja", "used", { n: 0 })).toBe("利用済み 0組");
	});
	it("英語は、1 件のときだけ単数形にする", () => {
		const counted = defineMessages(
			{ party: "{n}名", check: "{n}件の確認", both: "{a}組{b}名" },
			{ party: "{n} guests", check: "{n} items still need checking", both: "{a} bookings, {b} guests" },
		);
		const en = (key: "party" | "check" | "both", vars: Record<string, number>) => format(counted, "en", key, vars);
		expect([en("party", { n: 1 }), en("party", { n: 0 }), en("party", { n: 21 })]).toEqual([
			"1 guest",
			"0 guests",
			"21 guests",
		]);
		expect(en("check", { n: 1 })).toBe("1 item still needs checking");
		expect(en("both", { a: 1, b: 2 })).toBe("1 booking, 2 guests");
		expect(format(counted, "ja", "party", { n: 1 })).toBe("1名");
	});
	it("文字列で渡した番号は、そのまま出す", () => {
		expect(format(messages, "ja", "code", { code: "004821" })).toBe("予約番号 004821");
	});
});
