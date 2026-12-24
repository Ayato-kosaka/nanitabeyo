import { LEGAL, PRICING } from "../../features/lp/config";
import { env } from "../../lib/env";

/** 検索の対象にするページだけを載せる。準備中のページは、各ページの noindex と揃える */
export function loader() {
	const paths = [
		"/",
		"/features",
		"/demo",
		"/flow",
		"/privacy",
		...(PRICING.isVisible ? ["/pricing"] : []),
		...(LEGAL.isPublished ? ["/terms", "/tokushoho"] : []),
	];
	const urls = env.siteUrl ? paths.map((path) => `\t<url><loc>${env.siteUrl}${path}</loc></url>\n`).join("") : "";
	return new Response(
		`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}</urlset>\n`,
		{ headers: { "content-type": "application/xml; charset=utf-8" } },
	);
}
