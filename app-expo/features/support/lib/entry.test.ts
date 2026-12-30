import { supportEntryOf } from "./entry";

describe("応援の操作を押した後の行き先", () => {
	it("支払いへ進むのは、ブラウザ版だけ", () => {
		expect(supportEntryOf("web", true)).toBe("pay");
		expect(supportEntryOf("ios", true)).toBe("guide");
		expect(supportEntryOf("android", true)).toBe("guide");
	});

	it("案内を消す設定では、アプリだけで応援の操作を出さない", () => {
		expect(supportEntryOf("web", false)).toBe("pay");
		expect(supportEntryOf("ios", false)).toBeNull();
		expect(supportEntryOf("android", false)).toBeNull();
	});
});
