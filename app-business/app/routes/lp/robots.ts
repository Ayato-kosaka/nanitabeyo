import { env } from "../../lib/env";

/** ログインの内側・運営・お客様ごとの URL は、検索エンジンに読み取らせない */
const PRIVATE = ["/app/", "/ops/", "/embed/", "/m/", "/pay/", "/dev/"];

export function loader() {
	const lines = ["User-agent: *", "Allow: /", ...PRIVATE.map((path) => `Disallow: ${path}`)];
	if (env.siteUrl) lines.push("", `Sitemap: ${env.siteUrl}/sitemap.xml`);
	return new Response(`${lines.join("\n")}\n`, { headers: { "content-type": "text/plain; charset=utf-8" } });
}
