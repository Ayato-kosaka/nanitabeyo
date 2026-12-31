import type { LinksFunction, MetaFunction } from "react-router";
import { devPricingHtml } from "../../features/lp/devPricing.server";
import { PRICING, priceText } from "../../features/lp/pricing";
import { lpMeta } from "../../features/lp/seo";
import { HERO_LEAD } from "../../features/lp/site/copy";
import { Site } from "../../features/lp/site/Site";
import type { RouteHandle } from "../../root";
import type { Route } from "./+types/home";
import { Measure } from "./frame";

export const handle: RouteHandle = { face: "lp-b", isStatic: true };
export const meta: MetaFunction = () => lpMeta({ path: "/", description: HERO_LEAD });
/** 最初の画面の見出しと、アプリの画面の画像 */
export const links: LinksFunction = () => [
	{
		rel: "preload",
		href: "/lp/noto-sans-jp-900.woff2",
		as: "font",
		type: "font/woff2",
		crossOrigin: "anonymous",
	},
];
export const loader = () => ({ devPricing: devPricingHtml() });

export default function LpHome({ loaderData: { devPricing } }: Route.ComponentProps) {
	return (
		<>
			<div id="lp-site">
				<Site price={PRICING && priceText(PRICING)} />
			</div>
			{devPricing && <div dangerouslySetInnerHTML={{ __html: devPricing }} />}
			<Measure />
			<script src="/lp.js" type="module" />
		</>
	);
}
