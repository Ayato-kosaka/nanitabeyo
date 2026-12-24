#!/usr/bin/env node
/*
#2194 【設計】共有画像（app-expo/public/og/<ロケール>.jpg）と、紹介の 2 枚目の絵を焼く。

- 共有画像の右側は «いまのアプリの画面» を撮ったもの。描き起こした画面は、アプリが変わった日から嘘になる。
- 写真は 1 枚も入れない。出どころの記録がある写真がリポジトリに無い（料理も «だれと行く？» の人物も）。
  そのため «さがす» 画面の、場所と時間帯までを切り出す。写真が枠に入ったら止まる。
- 8 言語ぶん必ず揃える。1 枚でも欠けると、その言語の共有カードが絵ごと出ない。
- 店名・場所は出さない（場所は «現在地»）。出すなら «見本» と読める名前だけにする。

使い方（リポジトリの直下で）:

    .claude/skills/evidence-video/scripts/build-and-serve.sh start      # アプリの web 版を :8788 で配る
    node scripts/og/build.mjs                                           # 共有画像 8 枚
    node scripts/og/build.mjs onboarding                                # 紹介の 2 枚目
    .claude/skills/evidence-video/scripts/build-and-serve.sh stop

環境変数: APP_URL（既定 http://localhost:8788）/ CHROMIUM（ブラウザの実行ファイル）
書体は Noto Sans（OFL）を Google Fonts から取る。リポジトリには置かない。
*/
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "../..");
const { chromium } = createRequire(join(ROOT, "e2e-web/package.json"))("@playwright/test");

const APP_URL = process.env.APP_URL ?? "http://localhost:8788";
const OG_DIR = join(ROOT, "app-expo/public/og");
const ONBOARDING_DIR = join(ROOT, "app-expo/assets/images/onboarding");
const OG_MAX_BYTES = 200 * 1024;

/** 見出しを変えたら app-expo/constants/seoLocales.ts の imageAlt も同じ PR で直す */
const LOCALES = {
	"ja-JP": {
		font: "Noto Sans JP",
		brand: "なに食べよ",
		head: ["比べる前に、", "今日の店が決まる。"],
		body: "食べたい料理の写真を 1 枚選ぶと、\n近くの店が出てきます。",
		note: "無料・日本国内のお店に対応",
	},
	"en-US": {
		font: "Noto Sans",
		brand: "CraveCatch",
		head: ["Skip the comparing,", "just pick a dish."],
		body: "Choose one dish photo and see\nrestaurants nearby that serve it.",
		note: "Free. For restaurants in Japan.",
	},
	"fr-FR": {
		font: "Noto Sans",
		brand: "CraveCatch",
		head: ["Choisissez un plat,", "pas une liste."],
		body: "La photo d’un plat vous tente ?\nVoyez où le manger près de vous.",
		note: "Gratuit. Pour les restaurants au Japon.",
	},
	"zh-CN": {
		font: "Noto Sans SC",
		brand: "CraveCatch",
		head: ["不用反复比较，", "先选想吃的菜。"],
		body: "选一张想吃的菜品照片，\n就会显示附近的餐厅。",
		note: "免费使用，仅支持日本国内的餐厅",
	},
	"ar-SA": {
		font: "Noto Sans Arabic",
		brand: "CraveCatch",
		head: ["اختر طبقًا", "بدل مقارنة المطاعم."],
		body: "اختر صورة الطبق الذي تشتهيه\nلتظهر لك المطاعم القريبة.",
		note: "مجاني، ويشمل المطاعم داخل اليابان",
	},
	"ko-KR": {
		font: "Noto Sans KR",
		brand: "CraveCatch",
		head: ["비교는 그만,", "먹고 싶은 요리부터."],
		body: "먹고 싶은 요리 사진을 한 장 고르면\n가까운 식당이 나옵니다.",
		note: "무료, 일본 내 식당 지원",
	},
	"es-ES": {
		font: "Noto Sans",
		brand: "CraveCatch",
		head: ["Elige un plato,", "no una lista."],
		body: "Elige la foto del plato que te apetece\ny verás dónde comerlo cerca de ti.",
		note: "Gratis. Para restaurantes en Japón.",
	},
	"hi-IN": {
		font: "Noto Sans Devanagari",
		brand: "CraveCatch",
		head: ["तुलना छोड़ें,", "बस एक डिश चुनें।"],
		body: "पसंद की डिश की फ़ोटो चुनें और\nआस-पास के रेस्टोरेंट देखें।",
		note: "मुफ़्त, जापान के रेस्टोरेंट के लिए",
	},
};

const cacheDir = join(tmpdir(), "nanitabeyo-og-fonts");
mkdirSync(cacheDir, { recursive: true });

/** 取った書体は手元に残す（8 言語ぶんを毎回取り直さない） */
function fetchCached(url) {
	const file = join(cacheDir, createHash("sha1").update(url).digest("hex"));
	if (!existsSync(file)) {
		// woff2 と unicode-range の分割を返してもらうため、新しいブラウザの名乗りで取る
		const ua = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36";
		writeFileSync(file, execFileSync("curl", ["-sSfL", "-A", ua, url], { maxBuffer: 64 * 1024 * 1024 }));
	}
	return readFileSync(file);
}

/** family を name という名前で使えるようにする @font-face */
function fontFaces(family, name) {
	const weights = family === "Noto Color Emoji" ? "" : ":wght@400..800";
	return fetchCached(`https://fonts.googleapis.com/css2?family=${family.replaceAll(" ", "+")}${weights}&display=block`)
		.toString("utf8")
		.replaceAll(/font-family: '[^']+'/g, `font-family: '${name}'`);
}

const launch = () => chromium.launch(process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {});

async function serveFonts(context) {
	await context.route("https://fonts.gstatic.com/**", (route) =>
		route.fulfill({
			contentType: "font/woff2",
			headers: { "access-control-allow-origin": "*" },
			body: fetchCached(route.request().url()),
		}),
	);
}

const b64 = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
const USER_ID = "00000000-0000-4000-8000-000000000001";
const USER = {
	id: USER_ID,
	aud: "authenticated",
	role: "authenticated",
	email: "",
	is_anonymous: true,
	app_metadata: {},
	user_metadata: {},
	created_at: "2026-01-01T00:00:00Z",
	updated_at: "2026-01-01T00:00:00Z",
};
const SESSION = {
	access_token: `${b64({ alg: "HS256", typ: "JWT" })}.${b64({ sub: USER_ID, aud: "authenticated", role: "authenticated", exp: 4102444800, is_anonymous: true })}.sig`,
	token_type: "bearer",
	expires_in: 3600,
	expires_at: 4102444800,
	refresh_token: "sample",
	user: USER,
};
/** 時間帯の札の下に残す余白。次の見出し（«だれと行く？»）が入らない幅 */
const SCREEN_PADDING = 22;
const POSITION = { latitude: 35.6812, longitude: 139.7671 };

/** «さがす» 画面の上側（場所と時間帯まで）を、現在地・夜ごはん を選んだ状態で撮る */
async function captureSearch(browser, locale) {
	const context = await browser.newContext({
		viewport: { width: 430, height: 932 },
		deviceScaleFactor: 2,
		locale,
		colorScheme: "light",
		geolocation: POSITION,
		permissions: ["geolocation"],
	});
	const appOrigin = new URL(APP_URL).origin;
	await context.route("**", (route) => {
		const url = new URL(route.request().url());
		if (url.origin === appOrigin) return route.continue();
		if (url.pathname.endsWith("/auth/v1/user")) return route.fulfill({ json: USER });
		if (url.pathname.includes("/auth/v1/")) return route.fulfill({ json: SESSION });
		if (url.pathname.endsWith("/v1/locations/reverse-geocoding")) {
			return route.fulfill({
				json: {
					success: true,
					data: { location: POSITION, address: "country:JP", localLanguageCode: "ja" },
				},
			});
		}
		return route.fulfill({ json: { success: true, data: [] } });
	});
	await serveFonts(context);
	const page = await context.newPage();
	await page.addInitScript(() => localStorage.setItem("search_tutorial_seen_v1", "true"));
	await page.goto(`${APP_URL}/${locale}/search`);
	// 端末の標準の書体で出る画面なので、撮る機械に入っている書体で見た目が変わる。
	// 標準の名前へ同じ書体を割り当てて揃える（欧文 → その言語 → 絵文字。実機と同じ順）
	await page.addStyleTag({
		content: [
			fontFaces("Noto Sans", "Segoe UI"),
			fontFaces(LOCALES[locale].font, "Roboto"),
			fontFaces("Noto Color Emoji", "Helvetica"),
			// 場所を決めたあと、入力欄が縮まず現在地のボタンを枠の外へ押し出す（web だけ。実機では起きない）
			"input{min-width:0}",
		].join("\n"),
	});
	await page.getByTestId("search-current-location-button").click();
	await page.getByTestId("search-time-slot-dinner").click();
	// 画面は右から左の並びに対応していない（app-expo/lib/rtlLocales.ts）。見出しの行だけ «必須» の札が
	// 文字に貼り付いて崩れるので、その行を外した残りを使う。画面が対応したら、この 3 行を消す
	if (locale === "ar-SA") {
		await page.addStyleTag({
			content: '[data-testid="search-scroll-view"] div:has(> [role="heading"]){display:none!important}',
		});
	}
	await page.waitForFunction(() => [...document.images].every((image) => image.complete && image.naturalWidth > 0));
	await page.evaluate(() => document.fonts.ready);
	await page.waitForTimeout(1200);
	const slid = await page.evaluate(() =>
		[...document.querySelectorAll("*")].some((element) => element.scrollLeft !== 0),
	);
	if (slid) throw new Error(`${locale}: 画面が横にずれています（はみ出している部品がある）`);
	const slot = await page.getByTestId("search-time-slot-dinner").boundingBox();
	const height = Math.round(slot.y + slot.height + SCREEN_PADDING);
	const photo = await page.getByTestId("search-scene-solo").boundingBox();
	if (height > photo.y) throw new Error(`${locale}: 切り出す枠に «だれと行く？» の写真が入ります`);
	const shot = await page.screenshot({ clip: { x: 0, y: 0, width: 430, height } });
	await context.close();
	return shot;
}

const escapeHtml = (text) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;");

function ogHtml(locale, screen) {
	const copy = LOCALES[locale];
	const icon = readFileSync(join(ROOT, "app-expo/assets/images/icon.webp")).toString("base64");
	return `<!doctype html><html lang="${locale}" dir="${locale === "ar-SA" ? "rtl" : "ltr"}"><meta charset="utf-8"><style>
${fontFaces(copy.font, "Og Sans")}
${copy.font === "Noto Sans" ? "" : fontFaces("Noto Sans", "Og Latin")}
*{box-sizing:border-box;margin:0}
body{width:1200px;height:630px;overflow:hidden;background:#F8F9FA;color:#111827;font-family:"Og Sans","Og Latin",sans-serif;display:flex}
.copy{width:656px;display:flex;flex-direction:column;justify-content:center;padding-inline:72px 12px}
.brand{display:flex;align-items:center;gap:16px;font-size:30px;font-weight:700}
.brand img{width:60px;height:60px;border-radius:14px;background:#fff;box-shadow:0 0 0 1px #E5E7EB}
h1{margin-top:44px;font-size:${copy.font === "Noto Sans" ? 54 : 62}px;line-height:1.28;font-weight:800;white-space:nowrap}
.body{margin-top:28px;font-size:28px;line-height:1.6;color:#374151;white-space:pre}
.note{margin-top:30px;font-size:22px;line-height:1.5;color:#6B7280}
.screen{width:496px;align-self:center;border-radius:32px;overflow:hidden;background:#fff;box-shadow:0 0 0 1px #D1D5DB,0 18px 48px rgb(17 24 39/.14)}
.screen img{display:block;width:100%}
</style><div class="copy"><div class="brand"><img src="data:image/webp;base64,${icon}" alt=""><span>${escapeHtml(copy.brand)}</span></div>
<h1>${copy.head.map(escapeHtml).join("<br>")}</h1><p class="body">${escapeHtml(copy.body)}</p><p class="note">${escapeHtml(copy.note)}</p></div>
<div class="screen"><img src="data:image/png;base64,${screen.toString("base64")}" alt=""></div></html>`;
}

async function buildOg(locales) {
	const browser = await launch();
	try {
		for (const locale of locales) {
			const screen = await captureSearch(browser, locale);
			const context = await browser.newContext({ viewport: { width: 1200, height: 630 }, deviceScaleFactor: 1 });
			await serveFonts(context);
			const page = await context.newPage();
			await page.setContent(ogHtml(locale, screen), { waitUntil: "load" });
			await page.evaluate(() => document.fonts.ready);
			const overflow = await page.evaluate(() => {
				const copy = document.querySelector(".copy").getBoundingClientRect();
				return [...document.querySelectorAll("h1,.body,.note,.brand")]
					.map((element) => {
						const range = document.createRange();
						range.selectNodeContents(element);
						return range.getBoundingClientRect();
					})
					.some((box) => box.left < copy.left + 20 || box.right > copy.right - 12 || box.top < 24 || box.bottom > 606);
			});
			if (overflow) throw new Error(`${locale}: 文字が枠からはみ出しています。見出しか本文を短くしてください`);
			const path = join(OG_DIR, `${locale}.jpg`);
			await page.screenshot({ path, type: "jpeg", quality: 88 });
			const { size } = statSync(path);
			if (size > OG_MAX_BYTES) throw new Error(`${locale}: ${size} バイト（上限 ${OG_MAX_BYTES}）`);
			console.log(`${path} ${size} バイト`);
			await context.close();
		}
	} finally {
		await browser.close();
	}
}

async function buildOnboarding() {
	const browser = await launch();
	try {
		const context = await browser.newContext({ viewport: { width: 1080, height: 1440 }, deviceScaleFactor: 1 });
		await serveFonts(context);
		const page = await context.newPage();
		await page.goto(pathToFileURL(join(HERE, "onboarding-step2.html")).href);
		await page.addStyleTag({ content: fontFaces("Noto Sans JP", "Sample Sans") });
		await page.waitForFunction(() => [...document.images].every((image) => image.complete && image.naturalWidth > 0));
		await page.evaluate(() => document.fonts.ready);
		await page.waitForTimeout(500);
		const dir = mkdtempSync(join(tmpdir(), "nanitabeyo-onboarding-"));
		const png = join(dir, "step2-solution.png");
		await page.screenshot({ path: png, omitBackground: true });
		const path = join(ONBOARDING_DIR, "step2-solution.webp");
		// 圧縮の条件は app-expo/scripts/build-onboarding-images.py（6 枚まとめて変える道具）が正。1 枚だけなので同じ関数を借りる
		execFileSync("python3", [
			"-c",
			"import importlib.util,pathlib,sys;s=importlib.util.spec_from_file_location('b',sys.argv[1]);m=importlib.util.module_from_spec(s);s.loader.exec_module(m);m.convert(pathlib.Path(sys.argv[2]),'solution',pathlib.Path(sys.argv[3]))",
			join(ROOT, "app-expo/scripts/build-onboarding-images.py"),
			png,
			path,
		]);
		console.log(`${path} ${statSync(path).size} バイト`);
	} finally {
		await browser.close();
	}
}

const args = process.argv.slice(2);
if (args[0] === "onboarding") {
	await buildOnboarding();
} else {
	const unknown = args.filter((locale) => !(locale in LOCALES));
	if (unknown.length > 0) throw new Error(`知らない指定です: ${unknown.join(", ")}`);
	await buildOg(args.length > 0 ? args : Object.keys(LOCALES));
}
