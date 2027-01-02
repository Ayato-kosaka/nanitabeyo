import { renderToStaticMarkup } from "react-dom/server";
import { env } from "../../lib/env";
import { AMOUNT_KEYS, derivePrices, PRICE_NAMES, PRICING, type Pricing, type PriceText } from "./pricing";
import { Site } from "./site/Site";

/**
 * #2238 開発環境だけの、料金の表示。URL の #pricing=<base64url の JSON> から読み込む。
 *
 * 【設計】開発環境のビルドの記録と配信物は公開の場所に残るため、料金の設定を渡さない。代わりに、数値を {base} のまま残した
 * 表示を <template> に入れておき、リンクを開いた人のブラウザーの中だけで数値に置き換える。値はサーバーへ送信されない。
 * サーバーだけで動くファイル（.server）に置き、本番のビルドには含めない（scripts/assert-site-build.mjs が確認する）。
 */
const STORAGE_KEY = "lp-pricing";

/** ブラウザーの中で動く処理。文字列にして HTML に入れるため、外の変数を参照しない */
function showPrices(key: string, names: readonly string[], derive: typeof derivePrices) {
	const read = (text: string | null) => {
		try {
			const value: unknown = JSON.parse(text ?? "");
			if (typeof value !== "object" || value === null) return null;
			const { siteControllerProvisional: flag, ...amounts } = value as Record<string, unknown>;
			const isValid =
				typeof flag === "boolean" &&
				Object.keys(amounts).length === names.length &&
				names.every((name) => Number.isInteger(amounts[name]) && Number(amounts[name]) > 0);
			return isValid ? (value as Pricing) : null;
		} catch {
			return null;
		}
	};
	const [, code] = /^#pricing=([\w-]+)$/.exec(location.hash) ?? [];
	if (code) {
		history.replaceState(null, "", location.pathname + location.search);
		try {
			const text = atob(code.replace(/-/g, "+").replace(/_/g, "/"));
			if (read(text)) sessionStorage.setItem(key, text);
		} catch {
			// 壊れたリンクでは、料金を表示しないまま続ける
		}
	}
	const pricing = read(sessionStorage.getItem(key));
	const site = document.getElementById("lp-site");
	const priced = document.getElementById(key);
	if (!pricing || !site || !priced) return;
	const values: Record<string, number | string | boolean> = { ...pricing, ...derive(pricing) };
	site.innerHTML = priced.innerHTML.replace(/\{(\w+)\}/g, (_, name: string) => values[name]!.toLocaleString("ja-JP"));
}

/** トップページの末尾に入れる HTML。本番のビルドと、料金の設定があるビルドでは null */
export function devPricingHtml(): string | null {
	if (!env.isDevToolsEnabled || PRICING) return null;
	const tokens = Object.fromEntries(PRICE_NAMES.map((name) => [name, `{${name}}`])) as PriceText;
	const script = `(${showPrices})(${JSON.stringify(STORAGE_KEY)},${JSON.stringify(AMOUNT_KEYS)},${derivePrices})`;
	return `<template id="${STORAGE_KEY}">${renderToStaticMarkup(<Site price={tokens} />)}</template><script>${script}</script>`;
}
