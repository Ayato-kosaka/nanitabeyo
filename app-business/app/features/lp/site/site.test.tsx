import { readFileSync } from "node:fs";
import path from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { PRICING_KEYS, type Pricing, priceText } from "../pricing";
import * as copy from "./copy";
import { FUNCTIONS } from "./functions";
import { Site } from "./Site";
import { WIDTHS } from "./ui";

/** 実際の料金ではない、試験用の値 */
const PRICE = priceText(Object.fromEntries(PRICING_KEYS.map((key, index) => [key, 12_345 + index])) as Pricing);
const render = (price: typeof PRICE | null) => {
	const root = document.createElement("div");
	root.innerHTML = renderToStaticMarkup(<Site price={price} />);
	return root;
};
const sections = (root: Element) => [...root.querySelectorAll("main > section")].map((section) => section.id);
const PRICED = ["price", "benefit", "sim"];

it("料金の設定が無い場合は、料金に関する節・金額・入口を表示しない", () => {
	const root = render(null);
	expect(sections(root)).toEqual(sections(render(PRICE)).filter((id) => !PRICED.includes(id)));
	expect(root.textContent).not.toMatch(/\{\w+\}|(?<![\d,])[1-9][\d,]*円|契約期間と解約/);
	for (const id of PRICED) expect(root.querySelector(`a[href$="#${id}"]`)).toBeNull();
});

it("設定がある場合は、すべての金額と条件を設定から表示する", () => {
	const text = render(PRICE).textContent;
	expect(text).not.toMatch(/\{\w+\}/);
	for (const [name, value] of Object.entries(PRICE)) expect(text, name).toContain(value);
});

it("料金・特典・契約の条件の数値を、文に直接書かない", () => {
	const source = JSON.stringify([copy, FUNCTIONS]);
	expect(source.match(/(?<![\d,])[1-9][\d,]*(?:円|%|％|か月|日に1回)/g)).toBeNull();
});

it.each([
	["設定なし", null],
	["設定あり", PRICE],
])("ページの中のリンクの行き先があり、id が重複しない: %s", (_, price) => {
	const root = render(price);
	const ids = [...root.querySelectorAll("[id]")].map((element) => element.id);
	expect(ids.filter((id, at) => ids.indexOf(id) !== at)).toEqual([]);
	for (const link of root.querySelectorAll('a[href^="#"]')) expect(ids).toContain(link.getAttribute("href")!.slice(1));
});

it("パソコンとスマートフォンで、同じ機能・質問・ボタンの行き先を表示する", () => {
	const root = render(PRICE);
	const read = (selector: string) =>
		WIDTHS.map((d) => [...root.querySelectorAll(`.lp-${d} ${selector}`)].map((item) => item.textContent!.trim()));
	for (const selector of [".panel details li", ".faq-list summary span", ".contact .btn"]) {
		const [pc, sp] = read(selector);
		expect(pc!.length).toBeGreaterThan(0);
		expect(sp).toEqual(pc);
	}
});

it("表示する文字が、すべて書体に入っている", () => {
	const chars = new Set(readFileSync(path.join(import.meta.dirname, "font-chars.txt"), "utf8"));
	const missing = [...new Set(render(PRICE).textContent)].filter((char) => !chars.has(char));
	expect(missing, "scripts/lp-images/fonts.py を実行する").toEqual([]);
});
