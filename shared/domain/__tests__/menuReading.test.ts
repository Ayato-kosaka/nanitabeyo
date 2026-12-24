import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { fillDrafts, languagesToDraft, withoutStaleDrafts, type TaxToday, type Translations } from "../menu";
import { findOddPrices, toReadingRows, type ReadItem } from "../menuReading";

const TAX = { standard: 1000, food: 800 } satisfies TaxToday;
const item = (name: string, price: number | null, part: Partial<ReadItem> = {}): ReadItem => ({
	section: "焼き物",
	name,
	description: null,
	price,
	priceWithTax: null,
	priceNote: null,
	isAlcohol: false,
	isNameUnsure: false,
	isPriceUnsure: false,
	...part,
});
const read = (items: readonly ReadItem[], isTaxIncluded: boolean | null = null) => {
	let n = 0;
	return toReadingRows([{ page: 0, reading: { isTaxIncluded, problem: null, items } }], TAX, () => `row-${++n}`);
};
const issuesOf = (rows: ReturnType<typeof read>) => Object.fromEntries(rows.map((row) => [row.name, row.issues]));

describe("写真から読み取った品目", () => {
	it("同じ見出しの中で桁の違う価格だけに、確認を求める", () => {
		const rows = read([
			item("ねぎま", 190),
			item("つくね", 220),
			item("せせり", 2100),
			item("とりかわ", 170),
			item("ししとう", 16),
			item("盛り合わせ", 980),
		]);
		assert.deepEqual(issuesOf(rows), {
			ねぎま: [],
			つくね: [],
			せせり: ["price_digits"],
			とりかわ: [],
			ししとう: ["price_digits"],
			盛り合わせ: [],
		});
	});

	it("品目の少ない見出しは、メニュー全体と比べる。瓶のワインは疑わない", () => {
		const foods = [480, 520, 580, 620, 680].map((price, n) => item(`料理${n}`, price));
		const rows = read([
			...foods,
			item("ボトル", 4800, { section: "ワイン" }),
			item("グラス", 68000, { section: "ワイン" }),
		]);
		assert.deepEqual(
			rows.filter((row) => row.issues.length > 0).map((row) => row.name),
			["グラス"],
		);
	});

	it("1 円単位の価格は、ほかの品目もそうなら疑わない", () => {
		const rows = (prices: readonly number[]) => prices.map((price, n) => ({ id: `${n}`, section: null, price }));
		assert.deepEqual(findOddPrices(rows([580, 680, 480, 520, 638])), ["4"]);
		assert.deepEqual(findOddPrices(rows([638, 748, 528, 572, 627])), []);
	});

	it("税抜と税込が並んでいれば税込を使い、税率と合わないものに確認を求める", () => {
		const rows = read(
			[
				item("唐揚げ", 680, { priceWithTax: 748 }),
				item("枝豆", 380, { priceWithTax: 410 }),
				item("冷奴", 350, { priceWithTax: 885 }),
				item("漬物", 300),
			],
			false,
		);
		assert.deepEqual(
			rows.map(({ price, isTaxIncluded, issues }) => [price, isTaxIncluded, issues]),
			[
				[748, true, []],
				[410, true, []],
				[885, true, ["tax_mismatch"]],
				[300, false, []],
			],
		);
	});

	it("価格の無い品目と、同じ品目の 2 回目に確認を求める。時価は求めない", () => {
		const rows = read([
			item("お造り", null, { priceNote: "時価" }),
			item("煮魚", null),
			item("鶏の唐揚げ", 680),
			item("鶏の 唐揚げ", 680, { isNameUnsure: true }),
		]);
		assert.deepEqual(
			rows.map((row) => row.issues),
			[[], ["price_missing"], [], ["name_unsure", "duplicate"]],
		);
	});
});

describe("自動翻訳", () => {
	const source = {
		name: "唐揚げ",
		description: "にんにく醤油",
		translations: {
			en: { name: "Our karaage" },
			ko: { name: "가라아게", isDraft: true },
		} as Translations,
	};
	it("店舗が入力した言語は、空の説明があっても変えない", () => {
		assert.deepEqual(languagesToDraft(source, ["en", "ko", "fr"]), ["ko", "fr"]);
		assert.deepEqual(
			fillDrafts(source, {
				en: { name: "Fried chicken", description: "garlic" },
				ko: { name: "닭튀김", description: "마늘 간장" },
				fr: { name: "Poulet frit", description: "ail" },
				es: { description: "ajo" },
			}),
			{
				en: { name: "Our karaage" },
				ko: { name: "닭튀김", description: "마늘 간장", isDraft: true },
				fr: { name: "Poulet frit", description: "ail", isDraft: true },
			},
		);
	});
	it("日本語が変わったら、自動翻訳だけを取り除く", () => {
		assert.deepEqual(withoutStaleDrafts(source.translations), { en: { name: "Our karaage" } });
		assert.deepEqual(
			withoutStaleDrafts(source.translations, {
				ko: { isDraft: true, name: "가라아게" },
				fr: { name: "Poulet", isDraft: true },
			}),
			{ fr: { name: "Poulet", isDraft: true } },
		);
	});
});
