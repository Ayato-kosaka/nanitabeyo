import { beforeEach, expect, it, vi } from "vitest";
import { AMOUNT_KEYS } from "./pricing";

const flags = vi.hoisted(() => ({ isDevToolsEnabled: true, sitePricing: null }));
vi.mock("../../lib/env", async (original) => {
	const { env } = await original<typeof import("../../lib/env")>();
	return {
		env: {
			...env,
			...flags,
			get isDevToolsEnabled() {
				return flags.isDevToolsEnabled;
			},
		},
	};
});
const { devPricingHtml } = await import("./devPricing.server");

/** 実際の料金ではない、試験用の値 */
const EXAMPLE = {
	...Object.fromEntries(AMOUNT_KEYS.map((key, index) => [key, 12_345 + index])),
	siteControllerProvisional: true,
};
const linkOf = (value: unknown) =>
	`#pricing=${btoa(JSON.stringify(value)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")}`;

/** HTML を開いたときと同じ順に、テンプレートを置いてから処理を動かす */
function open(hash: string) {
	history.replaceState(null, "", `/${hash}`);
	const [, template, script] = /^(<template.*<\/template>)<script>(.*)<\/script>$/s.exec(devPricingHtml()!)!;
	document.body.innerHTML = `<div id="lp-site">料金なし</div>${template}`;
	new Function(script!)();
	return document.getElementById("lp-site")!;
}
beforeEach(() => {
	sessionStorage.clear();
	flags.isDevToolsEnabled = true;
});

it("リンクの料金を表示し、URL から消す。同じタブでは、次に開いたときも表示する", () => {
	expect(open(linkOf(EXAMPLE)).querySelector("#price")).not.toBeNull();
	expect(document.getElementById("lp-site")!.textContent).toContain("月額12,345円");
	expect(document.getElementById("lp-site")!.innerHTML).not.toMatch(/\{\w+\}/);
	expect(document.querySelector("#price .plan-2 .provisional")!.textContent).toBe("（仮）");
	expect(location.hash).toBe("");
	expect(open("").querySelector("#sim")).not.toBeNull();
});

it.each([
	["無い", ""],
	["壊れている", "#pricing=abc"],
	["項目が足りない", linkOf({ base: 1 })],
	["仮の値かどうかの指定が無い", linkOf({ ...EXAMPLE, siteControllerProvisional: undefined })],
	["数値ではない", linkOf({ ...EXAMPLE, base: "<img>" })],
])("料金が%s場合は、料金の無い表示のままにする", (_, hash) => {
	expect(open(hash).textContent).toBe("料金なし");
	expect(sessionStorage).toHaveLength(0);
});

it("本番のビルドには含めない", () => {
	flags.isDevToolsEnabled = false;
	expect(devPricingHtml()).toBeNull();
});
