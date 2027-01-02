import type { MetaDescriptor } from "react-router";
import { env } from "../../lib/env";

/**
 * #2194 紹介ページの検索・共有の設定。
 *
 * 【設計】公開する URL（VITE_SITE_URL）が決まるまでは、すべてのページを検索の対象から外す。
 * 仮の URL で登録されると、公開後も古い URL が検索結果に残る。
 */
const NAME = "なに食べよ ビジネス";
const HOME_TITLE = "飲食店の無料掲載と予約台帳";
/** 共有画像（scripts/lp-images/og.mjs）に書いてある文 */
const OG_ALT = "料理から決めるアプリ「なに食べよ」に、お店を無料で掲載。予約台帳の画面";
const urlOf = (path: string) => `${env.siteUrl}${path === "/" ? "/" : path}`;

export function lpMeta({
	path,
	title,
	description,
	isPublic = true,
}: {
	path: string;
	/** トップページでは省く */
	title?: string;
	description: string;
	/** false は、公開後も検索の対象にしないページ（準備中・下書き） */
	isPublic?: boolean;
}): MetaDescriptor[] {
	const fullTitle = title ? `${title} | ${NAME}` : `${NAME} | ${HOME_TITLE}`;
	const base = [
		{ title: fullTitle },
		{ name: "description", content: description },
		{ property: "og:type", content: "website" },
		{ property: "og:site_name", content: NAME },
		{ property: "og:title", content: fullTitle },
		{ property: "og:description", content: description },
		{ property: "og:locale", content: "ja_JP" },
		{ name: "twitter:card", content: "summary_large_image" },
	];
	if (!env.siteUrl) return [...base, { name: "robots", content: "noindex" }];
	return [
		...base,
		{ tagName: "link", rel: "canonical", href: urlOf(path) },
		{ property: "og:url", content: urlOf(path) },
		{ property: "og:image", content: urlOf("/lp/og.jpg") },
		{ property: "og:image:width", content: "1200" },
		{ property: "og:image:height", content: "630" },
		{ property: "og:image:alt", content: OG_ALT },
		...(isPublic ? [{ "script:ld+json": title ? breadcrumb(path, title) : site(description) }] : []),
		...(isPublic ? [] : [{ name: "robots", content: "noindex" }]),
	];
}

function site(description: string) {
	const organization = { "@id": urlOf("/#organization") };
	return {
		"@context": "https://schema.org",
		"@graph": [
			{
				"@type": "Organization",
				...organization,
				name: "なに食べよ",
				url: urlOf("/"),
				logo: urlOf("/icons/icon-512.png"),
			},
			{ "@type": "WebSite", name: NAME, url: urlOf("/"), inLanguage: "ja", publisher: organization },
			// 料金と評価は載せない。公開していない料金・存在しない評価を、検索結果に表示させない
			{
				"@type": "SoftwareApplication",
				name: NAME,
				description,
				url: urlOf("/"),
				applicationCategory: "BusinessApplication",
				operatingSystem: "iPadOS, iOS, Android, Windows, macOS",
				publisher: organization,
			},
		],
	};
}
const breadcrumb = (path: string, title: string) => ({
	"@context": "https://schema.org",
	"@type": "BreadcrumbList",
	itemListElement: [
		{ "@type": "ListItem", position: 1, name: NAME, item: urlOf("/") },
		{ "@type": "ListItem", position: 2, name: title, item: urlOf(path) },
	],
});
