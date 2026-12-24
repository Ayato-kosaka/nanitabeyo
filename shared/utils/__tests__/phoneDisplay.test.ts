import assert from "node:assert/strict";
import { test } from "node:test";

import { formatPhoneForDisplay } from "../phoneDisplay";

test("日本の番号は、市外局番の桁数に合わせて区切る", () => {
	for (const [e164, display] of [
		["+81368251234", "03-6825-1234"],
		["+81471234567", "04-7123-4567"],
		["+81452123456", "045-212-3456"],
		["+81997123456", "0997-12-3456"],
		["+81126722345", "01267-2-2345"],
		["+819012345678", "090-1234-5678"],
		["+815031234567", "050-3123-4567"],
		["+81120123456", "0120-123-456"],
	]) {
		assert.equal(formatPhoneForDisplay(e164), display);
	}
});

test("日本以外の番号は国番号つきで出す（国内表記だと日本の番号と見分けが付かない）", () => {
	assert.equal(formatPhoneForDisplay("+8225551234"), "+82 2 555 1234");
});

test("掛からない番号は出さない", () => {
	// 桁が足りない・多い、国番号が無い、数字でない
	for (const broken of ["+81368251", "+81368251234567", "+8112", "0368251234", "", "not-a-phone"]) {
		assert.equal(formatPhoneForDisplay(broken), null, broken);
	}
});
