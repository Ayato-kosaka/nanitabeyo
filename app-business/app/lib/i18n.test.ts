import { describe, expect, it } from "vitest";
import { defineMessages, format } from "./i18n";

describe("format", () => {
	const messages = defineMessages({ used: "利用済み {n}組", code: "予約番号 {code}" }, { used: "{n} used" });

	it("件数や人数は 3 桁ごとに区切る", () => {
		expect(format(messages, "ja", "used", { n: 1310 })).toBe("利用済み 1,310組");
		expect(format(messages, "en", "used", { n: 1310 })).toBe("1,310 used");
		expect(format(messages, "ja", "used", { n: 0 })).toBe("利用済み 0組");
	});
	it("文字列で渡した番号は、そのまま出す", () => {
		expect(format(messages, "ja", "code", { code: "004821" })).toBe("予約番号 004821");
	});
});
