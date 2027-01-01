import assert from "node:assert/strict";
import { test } from "node:test";
import type { ServingSlot } from "../../menu";
import { inheritSizeSlots } from "../sizes";

const sizes = (...names: string[]) => names.map((name) => ({ name }));
const known = (...rows: [string, ServingSlot | null][]) => rows.map(([name, servingSlot]) => ({ name, servingSlot }));

test("同じ名前のサイズは、登録済みの並び順で、選択できる時間帯を引き継ぐ", () => {
	const registered = known(["大盛り", "lunch"], ["大盛り", "dinner"], ["小盛り", null]);
	assert.deepEqual(inheritSizeSlots(sizes("大盛り", "大盛り", "小盛り"), registered), ["lunch", "dinner", null]);
	assert.deepEqual(inheritSizeSlots(sizes("小盛り", "大盛り", "大盛り"), registered), [null, "lunch", "dinner"]);
	assert.deepEqual(inheritSizeSlots(sizes("小盛り"), registered), [null], "両方を削除した表");
	assert.deepEqual(inheritSizeSlots([], registered), []);
});

test("同じ名前のサイズの件数が変わり、時間帯を決められない場合は null を返す", () => {
	const registered = known(["大盛り", "lunch"], ["大盛り", "dinner"]);
	assert.equal(inheritSizeSlots(sizes("大盛り"), registered), null);
	assert.equal(inheritSizeSlots(sizes("大盛り", "大盛り", "大盛り"), registered), null);
});

test("時間帯が 1 種類だけの名前は、件数が変わっても引き継ぐ。新しい名前は、料理と同じ時間帯とする", () => {
	const registered = known(["大", "dinner"]);
	assert.deepEqual(inheritSizeSlots(sizes("大", "大", "特大"), registered), ["dinner", "dinner", null]);
});
