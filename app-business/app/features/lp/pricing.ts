import { z } from "zod";
import { env } from "../../lib/env";

/**
 * #2238 店舗向けサイトに表示する、料金と特典の数値。
 *
 * 【設計】このリポジトリは公開のため、数値をここにも試験にも書かない。値はビルド時の設定（VITE_SITE_PRICING）から読み込む。
 * 文には {base} のような名前だけを書き、表示する時に数値へ置き換える。設定が無い場合は、料金に関する節を表示しない。
 */
const amount = z.number().int().positive();
const AMOUNTS = {
	/** 予約台帳の月額（税抜・1 店舗）。POS と連携しない場合 */
	base: amount,
	baseWithSite: amount,
	/** POS と連携する場合 */
	pos: amount,
	posWithSite: amount,
	/** 契約した店舗への特典 1: 毎月の応援費と、その期間（月数） */
	supportMonthly: amount,
	supportMonths: amount,
	/** 特典 2: クーポンの割引額の、毎月の上限・1 組の上限・同じお客様が次に利用できるまでの日数 */
	couponMonthly: amount,
	couponPerParty: amount,
	couponIntervalDays: amount,
	/** 応援費のうち、投稿した人への報酬に充てる割合（%）。残りは当社の運営費と書くため、100 にはしない */
	creatorShare: amount.max(99),
	/** 契約の単位（月数）と、毎月の利用開始日 */
	contractMonths: amount,
	startDay: amount.max(28),
};
export const pricingSchema = z
	.object({
		...AMOUNTS,
		/** サイトコントローラーありの料金（baseWithSite・posWithSite）が仮の値の間は true。金額に「（仮）」を付ける */
		siteControllerProvisional: z.boolean(),
	})
	.strict()
	.refine((value) => value.base < value.baseWithSite && value.pos < value.posWithSite, "order");
export type Pricing = z.infer<typeof pricingSchema>;
export const AMOUNT_KEYS = Object.keys(AMOUNTS) as (keyof typeof AMOUNTS)[];

/** 設定から計算する値。devPricing.server.tsx がブラウザーの中でも使うため、外の変数と関数を参照しない */
export function derivePrices(pricing: Pricing) {
	return {
		/** POS と連携しない場合の税込の月額 */
		baseTaxIncluded: Math.round(pricing.base * 1.1),
		/** 応援費のうち、当社の運営費に充てる割合（%） */
		operationShare: 100 - pricing.creatorShare,
		/** サイトコントローラーありの金額の「円」の後に付ける文字 */
		provisional: pricing.siteControllerProvisional ? "（仮）" : "",
	};
}
export type PriceName = keyof typeof AMOUNTS | keyof ReturnType<typeof derivePrices>;
export const PRICE_NAMES: readonly PriceName[] = [...AMOUNT_KEYS, "baseTaxIncluded", "operationShare", "provisional"];
/** 表示する文字にした料金 */
export type PriceText = Record<PriceName, string>;

export function priceText(pricing: Pricing): PriceText {
	const values = { ...pricing, ...derivePrices(pricing) };
	return Object.fromEntries(PRICE_NAMES.map((name) => [name, values[name].toLocaleString("ja-JP")])) as PriceText;
}
export const fillPrice = (text: string, price: PriceText) =>
	text.replace(/\{(\w+)\}/g, (_, key: keyof PriceText) => price[key]);

/** 設定の文字列（JSON）を読む。設定が無い場合は null。誤った設定では、料金を表示せずに公開しないよう、ビルドを止める */
export function parsePricing(text: string | null): Pricing | null {
	return text === null ? null : pricingSchema.parse(JSON.parse(text));
}
/** このビルドの設定。null の間は、料金に関する節を表示しない */
export const PRICING = parsePricing(env.sitePricing);
