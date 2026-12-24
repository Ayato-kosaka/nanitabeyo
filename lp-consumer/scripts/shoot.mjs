#!/usr/bin/env node
/*
#2194 【設計】一般向けサイトに載せるアプリの画面を撮影する。

- 載せる画面は、アプリの web 版を実際に操作して撮ったもの。描き起こした画面は、アプリが変わった日から嘘になる。
- 店名・場所・料理の写真はすべて見本に差し替える。実在の店舗・投稿は写さない。
- 評価の点数・件数・価格は渡さない（根拠の無い数字をサイトに載せない）。

使い方（リポジトリの直下で）:

    APP_DIST=<app-expo の expo export --platform web の出力> DISHES=<料理の写真のフォルダ> OUT=<出力先> \
        LOCALE=<ja-JP | en-US> node lp-consumer/scripts/shoot.mjs

DISHES には yakitori / sashimi / nabe / pasta / karaage / motsu-nikomi / steak-frites / zensai の .webp と、
店内の izakaya-in / bistro-in / izakaya-out の .webp を置く。サーバーは不要（応答はすべてこの中で返す）。
*/
import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const { chromium } = createRequire(join(ROOT, "e2e-web/package.json"))("@playwright/test");
const { APP_DIST, DISHES, OUT, CHROMIUM, LOCALE = "ja-JP" } = process.env;
if (!APP_DIST || !DISHES || !OUT) throw new Error("APP_DIST / DISHES / OUT を指定してください");
mkdirSync(OUT, { recursive: true });

const ORIGIN = "http://localhost:4390";
const TYPES = {
	".html": "text/html; charset=utf-8",
	".js": "text/javascript",
	".css": "text/css",
	".json": "application/json",
	".png": "image/png",
	".webp": "image/webp",
	".jpg": "image/jpeg",
	".svg": "image/svg+xml",
	".ico": "image/x-icon",
	".ttf": "font/ttf",
	".wasm": "application/wasm",
};
const img = (name) => `https://img.example.invalid/${name}.webp`;
const uuid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const POSITION = { latitude: 35.6595, longitude: 139.7005 };
const NOW = "2026-12-24T09:00:00.000Z";

const b64 = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
const user = {
	id: uuid(1),
	aud: "authenticated",
	role: "authenticated",
	email: "sample@example.com",
	is_anonymous: false,
	app_metadata: { provider: "google", providers: ["google"] },
	user_metadata: {},
	identities: [],
	created_at: NOW,
	updated_at: NOW,
};
const session = {
	access_token: `${b64({ alg: "HS256", typ: "JWT" })}.${b64({ sub: user.id, aud: "authenticated", role: "authenticated", exp: 4102444800 })}.sig`,
	token_type: "bearer",
	expires_in: 3600,
	expires_at: 4102444800,
	refresh_token: "sample",
	user,
};

/** 見本の料理・店名。画面を載せる言語を増やすときは、ここに足す */
const SAMPLES = {
	"ja-JP": {
		dishes: {
			nabe: ["鶏の水炊き", "寒い夜に、ふたりで囲む鍋", "湯気の立つ土鍋を挟んで、ゆっくり話せます。"],
			yakitori: ["焼き鳥", "少しずつ頼める焼き鳥", "好きな串を選びながら、会話が続きます。"],
			pasta: ["パスタ", "煮込みソースの平打ち麺", "落ち着いた店で、ゆっくり食べたい夜に。"],
			sashimi: ["刺身", "季節の魚を盛り合わせで", "いろいろな味を、少しずつ楽しめます。"],
			"steak-frites": ["ステーキ", "切り分けて食べるステーキ", "しっかり食べたい日に。"],
			zensai: ["前菜の盛り合わせ", "最初のひと皿を、分け合う", "軽く飲みながら話したい夜に。"],
			karaage: ["鶏の唐揚げ"],
			dashimaki: ["だし巻き玉子"],
			"motsu-nikomi": ["もつ煮込み"],
			"creme-brulee": ["クレームブリュレ"],
		},
		shops: ["見本酒場 灯り", "見本食堂 こみち", "見本ビストロ 窓辺", "見本鍋処 ゆげ"],
		friends: ["🐻 くま", "🐧 ペンギン", "🦊 きつね"],
	},
	"en-US": {
		dishes: {
			nabe: [
				"Chicken hot pot",
				"A hot pot for two on a cold night",
				"Share a steaming pot and take your time talking.",
			],
			yakitori: ["Yakitori", "Grilled skewers, a few at a time", "Pick the ones you like and keep talking."],
			pasta: ["Pasta", "Wide noodles in a slow-cooked sauce", "For a night when you want to linger."],
			sashimi: ["Sashimi", "Seasonal fish on one plate", "Try several kinds, a little of each."],
			"steak-frites": ["Steak", "A steak to slice and share", "For days when you want a full meal."],
			zensai: ["Appetizer platter", "Share the first plate", "For a light drink and a long talk."],
			karaage: ["Fried chicken"],
			dashimaki: ["Rolled omelet"],
			"motsu-nikomi": ["Offal stew"],
			"creme-brulee": ["Crème brûlée"],
		},
		shops: ["Sample Izakaya Akari", "Sample Diner Komichi", "Sample Bistro Mado", "Sample Hot Pot Yuge"],
		friends: ["🐻 Bear", "🐧 Penguin", "🦊 Fox"],
	},
};
const { dishes, shops: SHOPS, friends: FRIENDS } = SAMPLES[LOCALE];
/** 料理の候補。最初の 5 つは、サイトの先頭で選べる料理と同じ */
const CATEGORIES = ["nabe", "yakitori", "pasta", "sashimi", "steak-frites", "zensai"].map((id) => [id, ...dishes[id]]);
const recommendations = CATEGORIES.map(([id, category, topicTitle, reason]) => ({
	category,
	topicTitle,
	reason,
	categoryId: id,
	imageUrl: img(id),
	deepDiveFeatures: [],
	isSaved: false,
}));

const entry = (n, shop, dishId, name = dishes[dishId][0]) => ({
	restaurant: {
		id: uuid(100 + n),
		name: shop,
		name_language_code: LOCALE.slice(0, 2),
		image_url: img(n % 2 ? "izakaya-in" : "bistro-in"),
		image_path: null,
		google_place_id: `sample-${n}`,
		created_at: NOW,
		latitude: POSITION.latitude + n / 1000,
		longitude: POSITION.longitude + n / 1000,
		location: null,
		address_components: null,
		plus_code: null,
	},
	dish: {
		id: uuid(200 + n),
		name,
		restaurant_id: uuid(100 + n),
		category_id: dishId,
		created_at: NOW,
		updated_at: NOW,
		lock_no: 1,
		reviewCount: 0,
		averageRating: 0,
		categoryLabels: { [LOCALE.slice(0, 2)]: name },
		priceBand: null,
	},
	dish_media: {
		id: uuid(300 + n),
		dish_id: uuid(200 + n),
		media_path: "sample",
		thumbnail_path: "sample",
		media_type: "image",
		user_id: null,
		lock_no: 1,
		created_at: NOW,
		updated_at: NOW,
		media_processing_status: "completed",
		thumbnail_processing_status: "completed",
		render_type: "stored",
		isMine: false,
		isSaved: n === 0,
		isLiked: false,
		likeCount: 0,
		isEaten: false,
		mediaUrl: img(dishId),
		thumbnailImageUrl: img(dishId),
		video_duration_ms: null,
		externalEmbed: null,
	},
	dish_reviews: [],
});
const results = [entry(0, SHOPS[0], "yakitori"), entry(1, SHOPS[1], "karaage"), entry(2, SHOPS[3], "dashimaki")];

const saved = [
	["sashimi", 0, "want"],
	["pasta", 2, "want"],
	["yakitori", 0, "eaten"],
	["zensai", 2, "want"],
	["nabe", 3, "want"],
	["steak-frites", 2, "eaten"],
	["karaage", 1, "want"],
	["motsu-nikomi", 0, "eaten"],
	["creme-brulee", 2, "want"],
].map(([id, shop, status], n) => {
	const [name] = dishes[id];
	const at = new Date(Date.parse(NOW) - n * 2 * 86_400_000).toISOString();
	return {
		key: `sample-${n}`,
		status,
		occurredAt: at,
		savedAt: status === "want" ? at : null,
		eatenAt: status === "eaten" ? at : null,
		restaurant: { id: uuid(100 + shop), name: SHOPS[shop], image_url: img("izakaya-in") },
		dish: {
			id: uuid(400 + n),
			category_id: id,
			name,
			reviewCount: 0,
			averageRating: 0,
			categoryImageUrl: img(id),
			priceBand: null,
		},
		dishMedia: {
			id: uuid(500 + n),
			thumbnailImageUrl: img(id),
			mediaImageUrl: img(id),
			mediaType: "image",
			render_type: "stored",
		},
		myReview: null,
		distanceMeters: null,
	};
});

const CANDIDATES = ["sashimi", "steak-frites", "pasta", "yakitori"].map((id) => [id, ...dishes[id]]);
const voteDetail = (hasVoted) => ({
	session: {
		id: uuid(600),
		shareToken: "sample",
		hostUserId: user.id,
		searchContext: { location: POSITION, radius: 1000, priceLevels: [], localLanguageCode: LOCALE.slice(0, 2) },
		isHost: hasVoted,
		hasVoted,
		participantCount: hasVoted ? FRIENDS.length : 0,
		createdAt: NOW,
		updatedAt: NOW,
	},
	candidates: CANDIDATES.map(([id, name, tagline], n) => {
		const likes = [3, 2, 1, 0][n];
		return {
			id: uuid(700 + n),
			dishCategoryId: id,
			displayName: name,
			tagline,
			imageUrl: img(id),
			dishMediaIds: [],
			dishMediaSearchStatus: "not_searched",
			displayOrder: n,
			deletedAt: null,
			likeCount: hasVoted ? likes : 0,
			dislikeCount: hasVoted ? 3 - likes : 0,
			rank: hasVoted ? n + 1 : null,
			votes: hasVoted
				? FRIENDS.map((displayName, i) => ({
						participantId: uuid(800 + i),
						displayName,
						vote: i < likes ? "like" : "dislike",
						reaction: i < likes ? "like" : "dislike",
					}))
				: [],
		};
	}),
	participants: hasVoted
		? FRIENDS.map((displayName, i) => ({ id: uuid(800 + i), displayName, comment: null, createdAt: NOW }))
		: [],
});

/** Google Maps の読み込みを待つ部品がアプリ全体を包んでいるため、中身の無い代わりを返す */
const MAPS_STUB = `(() => {
	const any = () => new Proxy(function () {}, { get: (_, key) => (key === "prototype" ? {} : any()), apply: () => any(), construct: () => any() });
	window.google = { maps: any() };
	window.initMap?.();
	window.__googleMapsCallback?.();
})();`;

let hasVoted = false;
function api(url) {
	const path = url.pathname;
	if (path.endsWith("/v1/dish-categories/recommendations")) return recommendations;
	if (path.endsWith("/v1/dish-media/search")) return results;
	if (path.endsWith("/v1/locations/reverse-geocoding"))
		return { location: POSITION, address: "country:JP", localLanguageCode: LOCALE.slice(0, 2) };
	if (path.endsWith("/v1/users/me/dishes"))
		return { data: saved, nextCursor: null, meta: { oldestOccurredAt: saved.at(-1).occurredAt } };
	if (/\/v1\/dish-category-group-votes\/[^/]+$/.test(path)) return voteDetail(hasVoted);
	if (path.endsWith("/v1/coupons/restaurants")) return { items: [] };
	if (path.endsWith("/health")) return { status: "ok" };
	return path.endsWith("s") ? [] : {};
}
function file(path) {
	const base = join(APP_DIST, decodeURIComponent(path));
	for (const name of [base, `${base}.html`, join(base, "index.html"), join(APP_DIST, "index.html")]) {
		if (existsSync(name) && statSync(name).isFile()) return name;
	}
	return null;
}

const browser = await chromium.launch(CHROMIUM ? { executablePath: CHROMIUM } : {});
const context = await browser.newContext({
	viewport: { width: 390, height: 780 },
	deviceScaleFactor: 3,
	locale: LOCALE,
	timezoneId: "Asia/Tokyo",
	colorScheme: "light",
	geolocation: POSITION,
	permissions: ["geolocation"],
	hasTouch: true,
	isMobile: true,
});
await context.route("**", (route) => {
	const url = new URL(route.request().url());
	if (url.hostname === "img.example.invalid")
		return route.fulfill({ contentType: "image/webp", body: readFileSync(join(DISHES, url.pathname)) });
	if (url.pathname.includes("/auth/v1/"))
		return route.fulfill({ json: url.pathname.endsWith("/user") ? user : session });
	if (url.pathname.includes("/maps/api/js"))
		return route.fulfill({ contentType: "application/javascript", body: MAPS_STUB });
	if (url.pathname.startsWith("/v1/") || url.pathname === "/health")
		return route.fulfill({ json: { success: true, data: api(url) } });
	if (url.origin !== ORIGIN) return route.fulfill({ status: 204, body: "" });
	const name = file(url.pathname);
	return name
		? route.fulfill({ contentType: TYPES[extname(name)] ?? "application/octet-stream", body: readFileSync(name) })
		: route.fulfill({ status: 404, body: "" });
});
await context.addInitScript(() => {
	for (const key of [
		"search_tutorial_seen_v1",
		"topics_spotlight_tutorial_seen_v1",
		"my_dishes_spotlight_tutorial_seen_v1",
	])
		localStorage.setItem(key, "true");
});
const page = await context.newPage();
if (process.env.DEBUG)
	page.on("console", (message) => message.type() === "error" && console.log(message.text().slice(0, 1500)));
page.on("pageerror", (error) => console.log("PAGEERR", String(error).slice(0, 300)));
const settle = async () => {
	await page.evaluate(() => document.fonts.ready);
	await page.waitForTimeout(1800);
};
const shot = async (name) => {
	await settle();
	await page.screenshot({ path: join(OUT, `${name}.png`) });
	console.log("shot", name);
};
const only = process.argv.slice(2);
const step = async (name, run) => {
	if (only.length > 0 && !only.includes(name)) return;
	await run().catch(async (error) => {
		await page.screenshot({ path: join(OUT, `${name}-failed.png`) });
		console.log("FAILED", name, String(error).slice(0, 400));
		process.exitCode = 1;
	});
};

await step("search", async () => {
	await page.goto(`${ORIGIN}/${LOCALE}/search`);
	await page.getByTestId("search-current-location-button").click();
	await page.getByTestId("search-time-slot-dinner").click();
	await page.getByTestId("search-scene-date").click();
	await shot("search");
	await page.getByTestId("search-submit-button").click();
	await page.getByTestId("dish-categories-carousel").waitFor();
	// 下の一覧から料理を順に選ぶ。サイトの先頭で、選んだ料理に合わせて表示する
	for (const [n, [id]] of CATEGORIES.slice(0, 5).entries()) {
		await page.touchscreen.tap(42 + n * 60.5, 692);
		await shot(`choose-${id}`);
	}
	await page.touchscreen.tap(42 + 60.5, 692);
	await settle();
	await page.getByTestId("dish-categories-choose-button").filter({ visible: true }).nth(1).click();
	await page.getByText(SHOPS[0]).first().waitFor();
	await shot("result");
});
await step("vote", async () => {
	await page.goto(`${ORIGIN}/${LOCALE}/search/dish-category-group-votes/sample/vote`);
	await page.getByText(CANDIDATES[0][1]).first().waitFor();
	await shot("vote");
	hasVoted = true;
	await page.goto(`${ORIGIN}/${LOCALE}/search/dish-category-group-votes/sample`);
	await page.getByText(CANDIDATES[0][1]).first().waitFor();
	await shot("vote-result");
});
await step("saved", async () => {
	await page.goto(`${ORIGIN}/${LOCALE}/my-dishes`);
	await page.getByText(SHOPS[2]).first().waitFor();
	await shot("saved");
});
await browser.close();
