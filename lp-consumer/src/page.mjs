/** 一般向けサイトの 1 ページ。本文は JavaScript 無しで読める。文は messages/、色と余白は style.css */
import { FALLBACK_LOCALE } from "./locales.mjs";

const escape = (text) => text.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");

const image = ({ src, widths, sizes, width, height, alt, isFirst, className }) =>
	`<img${className ? ` class="${className}"` : ""} src="/img/${src}-${widths.at(-1)}.webp"${
		widths.length > 1
			? ` srcset="${widths.map((size) => `/img/${src}-${size}.webp ${size}w`).join(", ")}" sizes="${sizes}"`
			: ""
	} width="${width}" height="${height}" alt="${escape(alt)}" ${
		isFirst ? 'fetchpriority="high"' : 'loading="lazy"'
	} decoding="async" />`;

/** 先頭で選べる料理。順番は scripts/shoot.mjs の料理の候補と同じ */
export const DISHES = ["nabe", "yakitori", "pasta", "sashimi", "steak-frites"];

export function renderPage(page, pages, config) {
	const { messages: t, locale } = page;
	const { siteUrl, businessUrl, eventsUrl } = config;
	const web = config.webApp(locale);
	/** 見出し。語のまとまりごとに折り返す。日本語・中国語は、まとまりの間に空白を入れない */
	const lines = (parts) => parts.map((part) => `<span>${part}</span>`).join(/^(ja|zh)/.test(page.lang) ? "" : " ");
	const others = pages.filter((other) => other !== page);

	const screen = (name, alt, isFirst) =>
		image({
			src: `${locale}/screen-${name}`,
			widths: [390, 640],
			sizes: "(min-width: 1024px) 320px, 268px",
			width: 390,
			height: 780,
			alt,
			isFirst,
		});
	const get = (place) => `
		<div class="get" data-primary="${config.primaryCta}">
			<div class="stores">
				<a class="store" data-os="ios" href="${config.appStore(locale)}" data-lp="store_click" data-lp-id="ios-${place}"><img src="/badge-app-store-${locale}.svg" width="${t.get.appStoreSize[0]}" height="${t.get.appStoreSize[1]}" alt="${escape(t.get.appStore)}" /></a>
				<a class="store" data-os="android" href="${config.googlePlay(page.lang)}" data-lp="store_click" data-lp-id="android-${place}"><img src="/badge-google-play-${locale}.webp" width="161" height="48" alt="${escape(t.get.googlePlay)}" /></a>
			</div>
			<a class="web" href="${web}" data-lp="web_click" data-lp-id="${place}">${t.get.web}</a>
			<div class="qr">
				<img src="/qr-store.svg" width="112" height="112" alt="" loading="lazy" />
				<p>${t.get.qr}</p>
			</div>
		</div>`;
	const steps = ["search", "choose", "result"].map(
		(name, index) => `
				<li>
					${image({ src: `${locale}/step-${name}`, widths: [390, 760], sizes: "(min-width: 768px) 360px, 100vw", width: 390, height: 340, alt: t.how.steps[index].alt })}
					<h3>${t.how.steps[index].title}</h3>
					<p>${t.how.steps[index].body}</p>
				</li>`,
	);
	const businessLink = (text) =>
		`<a href="${businessUrl}" data-lp="other_site_click" data-lp-id="business">${text}</a>`;
	const faq = [
		...t.faq.items,
		...(businessUrl ? [["business-listing", t.faq.business, t.faq.businessAnswer(businessLink)]] : []),
	];

	return `<!doctype html>
<html lang="${page.lang}"${page.dir ? ` dir="${page.dir}"` : ""}>
<head>
	<meta charset="utf-8" />
	<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
	<title>${escape(t.title)}</title>
	<meta name="description" content="${escape(t.description)}" />
	<meta name="theme-color" content="#ffffff" />
	${siteUrl ? search(page, pages, config) : `<meta name="robots" content="noindex" />`}
	<meta property="og:type" content="website" />
	<meta property="og:site_name" content="${t.appName}" />
	<meta property="og:title" content="${escape(t.title)}" />
	<meta property="og:description" content="${escape(t.description)}" />
	<meta property="og:locale" content="${locale.replace("-", "_")}" />
	<meta name="twitter:card" content="summary_large_image" />
	<link rel="icon" href="/icon.webp" type="image/webp" />
	<link rel="stylesheet" href="/style.css" />
	<script src="/main.js" type="module"></script>
</head>
<body data-face="lp-b">
	<a class="skip" href="#main">${t.skip}</a>
	<header>
		<div class="wrap bar">
			<a class="logo" href="${page.path}"><img src="/icon.webp" width="32" height="32" alt="" />${t.appName}</a>
			<nav aria-label="${escape(t.nav.label)}">
				<a href="#how">${t.nav.how}</a>
				<a href="#faq">${t.nav.faq}</a>
				${businessUrl ? businessLink(t.nav.business) : ""}
			</nav>
			${others.length > 0 ? languageMenu(page, pages) : ""}
			<a class="cta" href="${config.storeRedirect}" data-lp="cta_click" data-lp-id="header">${t.get.header}</a>
		</div>
	</header>
	<main id="main">
		<section id="top" class="wrap hero">
			<div>
				<h1>${lines(t.hero.title)}</h1>
				<p class="lead">${t.hero.lead}</p>
				${get("top")}
				<p class="note">${t.hero.note}</p>
			</div>
			<div class="pick">
				<fieldset>
					<legend>${t.hero.pick}</legend>
					${DISHES.map(
						(dish, index) => `<label>
						<input type="radio" name="dish" value="${dish}"${index === 0 ? " checked" : ""} />
						${image({ src: `dish-${dish}`, widths: [240], width: 120, height: 120, alt: "", isFirst: true }).replace(' fetchpriority="high"', "")}
						<span>${t.dishes[dish]}</span>
					</label>`,
					).join("\n\t\t\t\t\t")}
				</fieldset>
				<div class="phone">
					${DISHES.map((dish, index) => screen(`choose-${dish}`, t.hero.screen(t.dishes[dish]), index === 0)).join("\n\t\t\t\t\t")}
				</div>
			</div>
		</section>

		<section id="how" class="alt">
			<div class="wrap">
				<h2>${lines(t.how.title)}</h2>
				<ol class="steps">${steps.join("")}
				</ol>
			</div>
		</section>

		<section id="scene" class="half">
			${image({ src: `${locale}/photo-choose`, widths: [560, 1120], sizes: "(min-width: 1024px) 50vw, 100vw", width: 560, height: 700, alt: t.scene.alt })}
			<div>
				<h2>${lines(t.scene.title)}</h2>
				<p>${t.scene.body}</p>
				<ul class="scenes">
					${t.scene.list.map((name) => `<li>${name}</li>`).join("\n\t\t\t\t\t")}
				</ul>
				<p>${t.scene.more}</p>
			</div>
		</section>

		<section id="vote" class="dark">
			<div class="wrap split">
				<div>
					<h2>${lines(t.vote.title)}</h2>
					${t.vote.body.map((text) => `<p>${text}</p>`).join("\n\t\t\t\t\t")}
				</div>
				<div class="pair">
					<div class="phone">${screen("vote", t.vote.alt)}</div>
					<div class="phone">${screen("vote-result", t.vote.resultAlt)}</div>
				</div>
			</div>
		</section>

		<section id="saved">
			<div class="wrap split">
				<div>
					<h2>${lines(t.saved.title)}</h2>
					${t.saved.body.map((text) => `<p>${text}</p>`).join("\n\t\t\t\t\t")}
				</div>
				<div class="phone">${screen("saved", t.saved.alt)}</div>
			</div>
		</section>

		<section id="order" class="alt">
			<div class="wrap aside">
				<h2>${lines(t.order.title)}</h2>
				<p>${t.order.body}</p>
			</div>
		</section>

		<section id="languages">
			<div class="wrap split">
				<div>
					<h2>${lines(t.languages.title)}</h2>
					<p>${t.languages.body}</p>
					<ul class="languages">
						${config.locales
							.map(
								(item) =>
									`<li><a href="${config.webApp(item.locale)}" lang="${item.lang}" hreflang="${item.lang}"${item.dir ? ` dir="${item.dir}"` : ""} data-lp="web_click" data-lp-id="${item.locale}">${item.name}</a></li>`,
							)
							.join("\n\t\t\t\t\t\t")}
					</ul>
				</div>
				${image({ src: "photo-table", widths: [768, 1536], sizes: "(min-width: 1024px) 560px, 100vw", width: 768, height: 512, alt: t.languages.alt, className: "photo" })}
			</div>
		</section>

		<section id="faq" class="alt">
			<div class="wrap aside">
				<h2>${t.faq.title}</h2>
				<div>
					${faq
						.map(
							([id, question, answer], index) => `<details id="${id}"${index === 0 ? " open" : ""}>
						<summary>${question}</summary>
						<p>${answer}</p>
					</details>`,
						)
						.join("\n\t\t\t\t\t")}
				</div>
			</div>
		</section>
${
	businessUrl
		? `
		<section id="business">
			<div class="wrap aside">
				<h2>${t.business.title}</h2>
				<div>
					<p>${t.business.body}</p>
					<p class="more">${businessLink(t.business.link)}</p>
				</div>
			</div>
		</section>
`
		: ""
}
		<section id="get" class="half dark last">
			${image({ src: "photo-street", widths: [800, 1600], sizes: "(min-width: 1024px) 50vw, 100vw", width: 1600, height: 900, alt: t.last.alt })}
			<div>
				<h2>${t.last.title}</h2>
				${get("last")}
			</div>
		</section>
	</main>
	<footer>
		<div class="wrap">
			<nav aria-label="${escape(t.footer.label)}">
				<a href="${config.appUrl}/${locale}/legal/terms">${t.footer.terms}</a>
				<a href="${config.appUrl}/${locale}/legal/privacy">${t.footer.privacy}</a>
				${businessUrl ? businessLink(t.nav.business) : ""}
			</nav>
			<p>${t.footer.sample}</p>
			<p>${t.footer.trademarks}</p>
		</div>
	</footer>
	<script type="module" src="/lp-measure.js" data-site="consumer"${eventsUrl ? ` data-endpoint="${eventsUrl}"` : ""}></script>
</body>
</html>
`;
}

/** 言語の切り替え。JavaScript が無くても開閉できる */
const languageMenu = (page, pages) => `<details class="menu">
				<summary aria-label="${escape(page.messages.nav.language)}: ${page.name}"><svg aria-hidden="true" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18" /></svg><span>${page.name}</span></summary>
				<ul>
					${pages
						.map(
							(item) =>
								`<li><a href="${item.path}" lang="${item.lang}" hreflang="${item.lang}"${item === page ? ' aria-current="page"' : ""} data-lp="language_click" data-lp-id="${item.locale}">${item.name}</a></li>`,
						)
						.join("\n\t\t\t\t\t")}
				</ul>
			</details>`;

/** 公開する URL が決まってから入れる、検索と共有のための情報 */
function search(page, pages, { siteUrl, appStore, googlePlay }) {
	const { messages: t, locale } = page;
	const url = (path) => `${siteUrl}${path}`;
	const organization = { "@id": url("/#organization") };
	const data = {
		"@context": "https://schema.org",
		"@graph": [
			{ "@type": "Organization", ...organization, name: t.appName, url: url("/"), logo: url("/icon.webp") },
			{ "@type": "WebSite", name: t.appName, url: url(page.path), inLanguage: page.lang, publisher: organization },
			// 評価の点数と件数は載せない。存在しない評価を、検索結果に表示させない
			{
				"@type": "MobileApplication",
				name: t.appName,
				description: t.description,
				applicationCategory: "LifestyleApplication",
				operatingSystem: "iOS, Android",
				offers: { "@type": "Offer", price: "0", priceCurrency: "JPY" },
				installUrl: [appStore(locale), googlePlay(page.lang)],
				publisher: organization,
			},
		],
	};
	return [
		`<link rel="canonical" href="${url(page.path)}" />`,
		...pages.map((item) => `<link rel="alternate" hreflang="${item.lang}" href="${url(item.path)}" />`),
		`<link rel="alternate" hreflang="x-default" href="${url(fallback(pages).path)}" />`,
		`<meta property="og:url" content="${url(page.path)}" />`,
		`<meta property="og:image" content="${url(`/og/${locale}.jpg`)}" />`,
		`<meta property="og:image:width" content="1200" />`,
		`<meta property="og:image:height" content="630" />`,
		`<meta property="og:image:alt" content="${escape(t.ogImageAlt)}" />`,
		`<script type="application/ld+json">${JSON.stringify(data).replaceAll("<", "\\u003c")}</script>`,
	].join("\n\t");
}
const fallback = (pages) => pages.find(({ locale }) => locale === FALLBACK_LOCALE) ?? pages[0];

export const renderSitemap = (pages, siteUrl) => `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">
${pages
	.map(
		(page) => `	<url>
		<loc>${siteUrl}${page.path}</loc>
${pages.map((item) => `		<xhtml:link rel="alternate" hreflang="${item.lang}" href="${siteUrl}${item.path}" />`).join("\n")}
		<xhtml:link rel="alternate" hreflang="x-default" href="${siteUrl}${fallback(pages).path}" />
	</url>`,
	)
	.join("\n")}
</urlset>
`;

/** 公開前は、検索の対象にしない（noindex を読ませるため、クロール自体は許可する） */
export const renderRobots = (siteUrl) =>
	`User-agent: *\nAllow: /\n${siteUrl ? `Sitemap: ${siteUrl}/sitemap.xml\n` : ""}`;

/** 見つからない URL。どの言語の人が開くか分からないため、ページのある言語をすべて並べる */
export const renderNotFound = (pages) => `<!doctype html>
<html lang="${pages[0].lang}">
<head>
	<meta charset="utf-8" />
	<meta name="viewport" content="width=device-width, initial-scale=1" />
	<title>${pages[0].messages.notFound.title}</title>
	<meta name="robots" content="noindex" />
	<link rel="icon" href="/icon.webp" type="image/webp" />
	<link rel="stylesheet" href="/style.css" />
</head>
<body data-face="lp-b">
	<main class="wrap not-found">
		${pages
			.map(
				({ lang, dir, path, messages: { notFound } }, index) => `<div lang="${lang}"${dir ? ` dir="${dir}"` : ""}>
			<h${index + 1}>${notFound.title}</h${index + 1}>
			<p>${notFound.body}</p>
			<p><a href="${path}">${notFound.link}</a></p>
		</div>`,
			)
			.join("\n\t\t")}
	</main>
</body>
</html>
`;
