// app-expo/__tests__/menuAllergens.test.ts
//
// #2194 店舗が登録できるアレルギーの全品目に、全言語の訳があることを固定する。
// 訳が無い品目は「cashew」のような内部コードのまま表示され、お客様が気付けない。

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ALLERGEN_WORDS } from "@shared/domain/import/allergens";

const DIR = join(__dirname, "../locales");
const codes = ALLERGEN_WORDS.map(({ code }) => code).sort();
const namesIn = (file: string): Record<string, string> =>
	JSON.parse(readFileSync(join(DIR, file), "utf8")).Restaurant.detail.menu.allergens;

describe("メニューのアレルギー品目の訳", () => {
	it.each(readdirSync(DIR).filter((file) => file.endsWith(".json")))("%s に全品目がある", (file) => {
		const names = namesIn(file);
		expect(Object.keys(names).sort()).toEqual(codes);
		expect(Object.values(names).every((name) => name.trim().length > 0)).toBe(true);
	});

	it("日本語は、店舗管理画面と同じ表記にする", () => {
		expect(namesIn("ja-JP.json")).toEqual(Object.fromEntries(ALLERGEN_WORDS.map(({ code, label }) => [code, label])));
	});
});
