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
			table: [...root.querySelectorAll("#price .amount > .provisional")].map((mark) => mark.parentElement!.textContent),
			faq: root.querySelector('[data-lp-id="without-pos"] p')!.textContent!.includes("（仮）"),
			note: root.querySelector(".price-notes")!.textContent!.includes("（仮）の金額は確定前です。"),
			sim: sim!.dataset.provisional,
		};
	};
	const site = [PRICE.baseWithSite, PRICE.posWithSite];
	expect(marks(PRICE)).toEqual({
		table: [...site.map((amount) => `月額${amount}円（仮）`), ...site.map((amount) => `${amount}円（仮）`)],
		faq: true,
		note: true,
		sim: "（仮）",
	});
	expect(marks(FIXED)).toEqual({ table: [], faq: false, note: false, sim: "" });
});

afterEach(() => vi.doUnmock("./preparing"));
/** 連携の一覧の見出し。スマートフォンでは、全機能の一覧の最後に置く */
const CONNECTIONS = { pc: ".lp-pc .connections h3", sp: ".lp-sp .all-functions section:last-of-type h3" };
const PARTS = ["solve", "functions", "price", "benefit", "sim", "faq"];
it("提供の準備中の機能には札を付け、連携の注記は料金の節にまとめる。一覧から外すと消える", async () => {
	const read = (root: Element) => ({
		tags: PARTS.filter((id) => root.querySelector(`#${id} .is-soon`)),
		notes: PARTS.filter((id) => /提供の準備中/.test(root.querySelector(`#${id}`)!.textContent!)),
	});
	const root = render(PRICE);
	// シミュレーションの文は、準備中の連携を選択した場合だけ表示する。スマートフォンの計算の欄は、料金の節の中にある
	expect(root.querySelectorAll('#sim .lp-pc [data-sim-out="soon"][hidden]')).toHaveLength(1);
	expect(root.querySelectorAll('#price .lp-sp [data-sim-out="soon"][hidden]')).toHaveLength(1);
	// 解決の節は札だけとし、準備中の説明の文は、対象の機能の条件を書く節に置く
	expect(read(root)).toEqual({
		tags: ["solve", "functions", "price", "benefit", "sim"],
		notes: ["price", "benefit", "sim", "faq"],
	});
	const notes = {
		pc: ["掲載の条件", "契約・解約", "準備中の機能"],
		// 掲載・契約・利用開始の条件は、料金の枠の中に項目と値で書く
		sp: ["準備中の機能"],
	};
	const terms = [".fee-listing", ".fee-ledger"].map((plan) =>
		[...root.querySelectorAll(`#price .lp-sp ${plan} .terms dt`)].map((name) => name.textContent),
	);
	expect(terms).toEqual([
		["ネット予約", "掲載の条件"],
		["初期費用", "契約", "解約金", "利用と料金の開始"],
	]);
	expect(root.querySelector("#flow .lp-sp")!.textContent).toContain("縦長の料理写真5枚以上を登録します。");
	for (const d of WIDTHS) {
		const names = [...root.querySelectorAll(`.lp-${d} .price-notes dt`)].map((name) => name.textContent);
		expect(names).toEqual(notes[d]);
		expect(root.querySelector(CONNECTIONS[d])!.textContent).toBe("連携サービス");
		const benefit = root.querySelector(`#benefit .lp-${d}`)!.textContent;
		expect(benefit).toContain(`特典の開始前にご契約の店舗は、特典の開始月から${PRICE.supportMonths}か月間`);
		expect(benefit).toContain("特典の開始日から、予約台帳の契約期間中");
		expect(benefit).toContain("開始日は、決まり次第ご案内します。");
		expect(root.querySelectorAll(`#benefit .lp-${d} .is-soon`)).toHaveLength(2);
	}
	// スマートフォンでは、欄を開かない状態の札を、対象の機能がある 3 つの節（解決・料金・特典）だけに付ける
	const closed = [...root.querySelectorAll(".lp-sp .is-soon")].filter(
		(tag) => !tag.closest("details") || tag.closest("summary"),
	);
	expect(closed.map((tag) => tag.closest("section[id]")!.id)).toEqual(["solve", "price", "benefit", "benefit"]);
	// 動作していない機能に、利用できることを示すアイコンを付けない
	const row = [...root.querySelectorAll("#price tr")].find((each) => /自動連携$/.test(each.firstChild!.textContent!))!;
	expect(row.lastChild!.textContent).toBe("提供準備中");

	vi.resetModules();
	vi.doMock("./preparing", async (original) => {
		const actual = await original<typeof import("./preparing")>();
		const list = { isPreparing: () => false, connectionNote: () => "", benefitNote: () => null };
		return { ...actual, PREPARING: [], ...list };
	});
	const { Site: Released } = await import("./Site");
	const released = document.createElement("div");
	released.innerHTML = renderToStaticMarkup(<Released price={PRICE} />);
	expect(read(released)).toEqual({ tags: [], notes: [] });
	expect(released.textContent).not.toMatch(/準備中|特典の開始/);
	for (const d of WIDTHS) expect(released.querySelector(CONNECTIONS[d])!.textContent).toBe("連携できるサービス");
	// シミュレーションは、どの条件でも利用開始日の文だけになる
	expect(released.querySelector('[data-price] :is([data-soon], [data-sim-out="soon"])')).toBeNull();
});

it("クーポンは、お客様に表示される条件に合わせ、予約台帳の機能として数える", () => {
	const names = (id: string) =>
		FUNCTIONS.find((each) => each.id === id)!.groups.flatMap((group) => group.items.map((item) => item.name));
	expect(names("listing").join()).not.toContain("クーポン");
	expect(names("ledger").join()).toContain("クーポン");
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
	const read = (selector: string) => [...root.querySelectorAll(selector)].map((item) => item.textContent!.trim());
	for (const [pc, sp] of [
		[".lp-pc .panel details li", ".lp-sp .all-functions li"],
		[".lp-pc .faq-list summary span", ".lp-sp .faq-list summary span"],
	] as const) {
		expect(read(pc).length).toBeGreaterThan(0);
		expect(read(sp)).toEqual(read(pc));
	}
	// お問い合わせは、スマートフォンでは掲載の申込みを最後に置く
	const [pc, sp] = WIDTHS.map((d) =>
		[...root.querySelectorAll<HTMLElement>(`#contact .lp-${d} a`)]
			.map((link) => `${link.dataset.lpId}: ${(link.lastElementChild!.previousSibling as Text).textContent}`)
			.sort(),
	);
	expect(pc).toHaveLength(5);
	expect(sp).toEqual(pc);
	// 代表の機能は、まとまりごとに 4 件
	for (const id of ["listing", "ledger"]) expect(read(`.lp-sp .feature.is-${id} li`)).toHaveLength(4);
	expect(read(".lp-sp .feature.is-ledger li")).toContain("自動配席");
});

it("スマートフォンでは、申込みと準備の判断に必要な条件を、折りたたむ欄の外に書く", () => {
	const read = (price: typeof PRICE | null, id: string) => {
		const root = render(price);
		for (const details of root.querySelectorAll("details")) details.remove();
		return root.querySelector(`#${id} .lp-sp`)!.textContent!;
	};
	const flow = read(PRICE, "flow");
	expect(flow).toContain("料理カテゴリー・価格と、縦長の料理写真5枚以上を登録します。");
	expect(flow).toContain(`${PRICE.startDay}日のお申し込みは当日から始まります。`);
	expect(read(null, "flow")).not.toContain("日のお申し込みは");
	const benefit = read(PRICE, "benefit");
	expect(benefit).toContain(`月額料金の発生月から${PRICE.supportMonths}か月間`);
	expect(benefit).toContain(`特典の開始前にご契約の店舗は、特典の開始月から${PRICE.supportMonths}か月間`);
	// 負担の対象は、アプリのクーポンと、アプリからの予約だけ
	expect(benefit).toContain("「なに食べよ」から予約した会員が来店時に利用したアプリのクーポンの割引額");
	expect(benefit).toContain(`1組につき${PRICE.couponPerParty}円まで`);
	expect(benefit).toContain("期間特典の開始日から、契約期間中");
	expect(read(null, "offline")).toContain("接続が切れても、空席を確認できます。");
	expect(read(PRICE, "demo")).toContain("席の移動と、通信が切れた場合の動作も確認できます。");
});

it("表示する文字が、すべて書体に入っている", () => {
	const chars = new Set(readFileSync(path.join(import.meta.dirname, "font-chars.txt"), "utf8"));
	const missing = [...new Set(render(PRICE).textContent)].filter((char) => !chars.has(char));
	expect(missing, "scripts/lp-images/fonts.py を実行する").toEqual([]);
});
