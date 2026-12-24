import { buildTelUrl } from "./telUrl";

describe("#2194 buildTelUrl", () => {
	it.each([
		["+81300001234", "tel:+81300001234"],
		["+819012345678", "tel:+819012345678"],
		["+14155552671", "tel:+14155552671"],
	])("%s は国番号つきのまま", (e164, expected) => {
		expect(buildTelUrl(e164)).toBe(expected);
	});

	it.each([
		["+81120123456", "tel:0120123456"],
		["+818001234567", "tel:08001234567"],
		["+81570012345", "tel:0570012345"],
		["+81990123456", "tel:0990123456"],
	])("%s は国番号を付けると掛からないので国内の番号にする", (e164, expected) => {
		expect(buildTelUrl(e164)).toBe(expected);
	});
});
