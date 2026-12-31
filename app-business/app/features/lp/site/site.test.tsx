import { readFileSync } from "node:fs";
import path from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { AMOUNT_KEYS, type Pricing, priceText } from "../pricing";
import * as copy from "./copy";
import { FUNCTIONS } from "./functions";
import { Site } from "./Site";
import { WIDTHS } from "./ui";

/** 実際の料金ではない、試験用の値 */
const AMOUNTS = Object.fromEntries(AMOUNT_KEYS.map((key, index) => [key, 12_345 + index]));
const PRICE = priceText({ ...AMOUNTS, siteControllerProvisional: true } as Pricing);
const FIXED = priceText({ ...AMOUNTS, siteControllerProvisional: false } as Pricing);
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
	expect(root.textContent).not.toMatch(/\{\w+\}|(?<![\d,])[1-9][\d,]*円|月額|契約期間と解約/);
	expect(root.querySelector("#faq")!.textContent).toContain("料金は、お問い合わせください。");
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

it("ほかの製品との比較を書かず、連携の一覧には金額を書かない", () => {
	const root = render(PRICE);
	expect(root.textContent).not.toMatch(/他社|他の予約台帳/);
	for (const list of root.querySelectorAll(".connections")) expect(list.textContent).not.toMatch(/円|月額/);
});

it("サイトコントローラーありの料金が仮の値の間だけ、金額に（仮）を付ける", () => {
	const marks = (price: typeof PRICE) => {
		const root = render(price);
		const [sim] = root.querySelectorAll<HTMLElement>("[data-provisional]");
		return {
			// 列・行の 2 つの金額を、パソコンとスマートフォンの両方に表示する
			table: [...root.querySelectorAll("#price .provisional")].map((mark) => mark.parentElement!.textContent),
			faq: root.querySelector('[data-lp-id="without-pos"] p')!.textContent!.includes("（仮）"),
			sim: sim!.dataset.provisional,
		};
	};
	const site = [PRICE.baseWithSite, PRICE.posWithSite];
	expect(marks(PRICE)).toEqual({
		table: [...site.map((amount) => `月額${amount}円（仮）`), ...site.map((amount) => `${amount}円（仮）`)],
		faq: true,
		sim: "（仮）",
	});
	expect(marks(FIXED)).toEqual({ table: [], faq: false, sim: "" });
});

afterEach(() => vi.doUnmock("./preparing"));
it("提供の準備中の機能には札と注記を付け、一覧から外すと消える", async () => {
	const read = (root: Element) => ({
		tags: ["solve", "functions", "price", "sim"].filter((id) => root.querySelector(`#${id} .is-soon`)),
		notes: ["solve", "functions", "price", "benefit", "sim"].filter((id) => root.querySelector(`#${id} .soon-note`)),
		faq: /提供の準備中/.test(root.querySelector("#faq")!.textContent!),
	});
	const root = render(PRICE);
	expect(read(root)).toEqual({
		tags: ["solve", "functions", "price", "sim"],
		notes: ["solve", "functions", "price", "benefit", "sim"],
		faq: true,
	});
	// 動作していない機能に、利用できることを示すアイコンを付けない
	const row = [...root.querySelectorAll("#price tr")].find((each) => /自動連携$/.test(each.firstChild!.textContent!))!;
	expect(row.lastChild!.textContent).toBe("提供準備中");

	vi.resetModules();
	vi.doMock("./preparing", async (original) => {
		const actual = await original<typeof import("./preparing")>();
		const list = { isPreparing: () => false, connectionNotes: () => [], benefitNote: () => null };
		return { ...actual, PREPARING: [], ...list };
	});
	const { Site: Released } = await import("./Site");
	const released = document.createElement("div");
	released.innerHTML = renderToStaticMarkup(<Released price={PRICE} />);
	expect(read(released)).toEqual({ tags: [], notes: [], faq: false });
	expect(released.textContent).not.toContain("準備中");
});

it("予約台帳の画面と同じ用語を使う", () => {
	const root = render(PRICE);
	const alts = [...root.querySelectorAll("img")].map((image) => image.alt);
	expect([root.textContent, ...alts].join("\n")).not.toMatch(/仮受付|席割り|来店中|卓未定|受付箱/);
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
