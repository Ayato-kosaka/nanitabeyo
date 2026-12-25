import assert from "node:assert/strict";
import { test } from "node:test";
import { formatPhoneForDisplay } from "../../utils/phoneDisplay";
import { phoneText } from "../phone";

test("区切りが一意に決まる番号は、番号計画どおりに区切る", () => {
	for (const e164 of [
		"+81300001234",
		"+81612345678",
		"+819012345678",
		"+815031234567",
		"+81120123456",
		"+81570012345",
	]) {
		assert.equal(phoneText(e164), formatPhoneForDisplay(e164));
		assert.match(phoneText(e164), /-/);
	}
});

test("市外局番の長さが決まらない番号と、国の外の番号は区切らない", () => {
	assert.equal(phoneText("+81452123456"), "0452123456");
	assert.equal(phoneText("+8225551234"), "+8225551234");
});
