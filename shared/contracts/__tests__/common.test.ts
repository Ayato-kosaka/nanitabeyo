import test from "node:test";
import assert from "node:assert/strict";
import { optionalTextSchema, textSchema } from "../common";

test("DB に保存できない文字（U+0000、対になっていないサロゲート）を含む文は断る。絵文字と改行は受け付ける", () => {
	for (const schema of [textSchema(20), optionalTextSchema(20)]) {
		for (const text of ["前\u0000後", "\u0000", "前\ud83d後", "\ude00", "\ude00\ud83d"]) {
			const result = schema.safeParse(text);
			assert.equal(result.success, false, JSON.stringify(text));
			assert.equal(result.error?.issues[0].message, "not_storable");
		}
		for (const text of ["鶏\n串 🍗", "👨‍👩‍👧", "が"]) assert.equal(schema.parse(` ${text} `), text);
	}
	assert.deepEqual(
		[undefined, null, "", "  "].map((value) => optionalTextSchema(20).parse(value)),
		[null, null, null, null],
	);
	assert.equal(textSchema(20).safeParse("  ").success, false);
});
