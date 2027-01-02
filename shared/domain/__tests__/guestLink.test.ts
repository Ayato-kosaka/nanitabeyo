import assert from "node:assert/strict";
import { test } from "node:test";
import { isLinkCode, linkKindOf } from "../guestLink";

test("短い形と、以前に送信した長い形の、どちらからも種類が分かる", () => {
	assert.equal(linkKindOf("m0123456789a"), "m");
	assert.equal(linkKindOf("w0123456789a"), "w");
	assert.equal(linkKindOf("pABCDEFGHIJK"), "p");
	assert.equal(linkKindOf(`nbm_${"a".repeat(43)}`), "m");
	assert.equal(linkKindOf(`nbw_${"-".repeat(43)}`), "w");
});

test("長さ・種類・文字のどれかが異なるものは受け付けない", () => {
	for (const wrong of [
		"",
		"m0123456789",
		"m0123456789ab",
		"x0123456789a",
		"m0123456789-",
		"m0123456789a\n",
		`nbm_${"a".repeat(42)}`,
		`nbx_${"a".repeat(43)}`,
	]) {
		assert.equal(linkKindOf(wrong), null, JSON.stringify(wrong));
	}
	assert.equal(isLinkCode(`nbm_${"a".repeat(43)}`), false);
});
