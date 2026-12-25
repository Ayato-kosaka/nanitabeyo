#!/usr/bin/env node
/**
 * #2197 手元の «見本酒場» に、メニュー・コース・写真・お知らせの見本を入れる。画面と客のページを «中身のある店» で見るため。
 *
 *   node scripts/local-business/sample-menu.mjs --images <見本の写真のフォルダ> [--db nb_local]
 *   node scripts/local-business/sample-menu.mjs --big      品 200 の大きいメニューも足す
 *
 * 【設計】
 * - 書く先は api.sh が作った «見本酒場» だけ。店の id を決め打ちし、localhost 以外の API では動かない。
 *   見本の写真を実在の店のページに出すと、客に嘘の写真を見せることになる。
 * - DB へ直接は書かず、店の画面と同じ口を通す。画像の大きさ・向き・権限も本物と同じ道で入る。
 * - 写真は配らない（フォルダが無ければ、写真なしで入る）。
 */
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";

const SAMPLE_STORE_ID = "00000000-0000-4000-8000-000000000011";
const { values: args } = parseArgs({
	options: { images: { type: "string" }, db: { type: "string" }, big: { type: "boolean", default: false } },
});
const db = args.db ?? process.env.NB_LOCAL_DB ?? "nb_local";
const local = JSON.parse(readFileSync(join(tmpdir(), `${db}.json`), "utf8"));
if (new URL(local.apiBaseUrl).hostname !== "localhost") throw new Error("手元の API にだけ入れられます");
if (!local.stores.some((store) => store.id === SAMPLE_STORE_ID)) throw new Error("見本酒場がありません");
const base = `${local.apiBaseUrl}/v1/business/stores/${SAMPLE_STORE_ID}`;

async function call(method, path, body, type = "application/json") {
	const response = await fetch(`${base}${path}`, {
		method,
		headers: {
			authorization: `Bearer ${local.tokens.manager}`,
			...(body === undefined ? {} : { "content-type": type }),
		},
		body: type === "application/json" ? JSON.stringify(body) : body,
	});
	if (response.status === 204) return null;
	const reply = await response.json();
	if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${JSON.stringify(reply).slice(0, 400)}`);
	return reply.data;
}
const picture = (name) => {
	const file =
		args.images && ["1536", "1200"].map((size) => join(args.images, `${name}-${size}.webp`)).find(existsSync);
	return file ? readFileSync(file) : null;
};
const uploaded = new Map();
async function imagePath(name) {
	const bytes = name && picture(name);
	if (!bytes) return null;
	if (!uploaded.has(name)) uploaded.set(name, (await call("POST", "/media/images", bytes, "image/webp")).image.path);
	return uploaded.get(name);
}
/** 料理の写真。縦長に切り抜かれて、品目の料理カテゴリーの投稿になる */
async function menuPhotos(names) {
	const photos = [];
	for (const name of [names].flat()) {
		const bytes = name && picture(name);
		if (!bytes) continue;
		const { uploadPath } = await call("POST", "/media/menu-photos", bytes, "image/webp");
		photos.push({ uploadPath });
	}
	return photos;
}
/** 品目名から決まらない料理は、画面と同じ検索で選ぶ */
async function categoryId(word) {
	const [found] = await call("GET", `/dish-categories?q=${encodeURIComponent(word)}`);
	if (!found) throw new Error(`料理カテゴリーがありません: ${word}（api.sh --reset で DB を作り直してください）`);
	return found.id;
}

const listed = (allergens, mayContain = []) => ({ allergenStatus: "listed", allergens, mayContain });
const drink = { isAlcohol: true, allergenStatus: "none", allergens: [], mayContain: [] };
const en = (name) => ({ translations: { en: { name } } });
/** [名前, 値段, 写真（複数は配列）, ほか]。category は、名前から決まらない料理カテゴリーを探す言葉 */
const GRAND = {
	おすすめ: [
		[
			"刺身の盛り合わせ",
			1480,
			"d-sashimi",
			{
				category: "刺身",
				description: "その日に入った魚を 5 種。わさびは静岡のもの",
				isSignature: true,
				labels: ["recommended"],
				...en("Assorted sashimi"),
			},
		],
		["本日の焼き魚", null, null, { priceNote: "時価" }],
		[
			"もつ煮込み",
			580,
			"d-motsu-nikomi",
			{
				description: "味噌で 6 時間。七味をかけてどうぞ",
				labels: ["popular"],
				...listed(["soybean", "wheat", "pork"]),
			},
		],
		["鶏とつくねの寄せ鍋", 2480, "d-nabe", { priceNote: "2 名様から", description: "しめは雑炊かうどん" }],
	],
	"前菜・サラダ": [
		["前菜の盛り合わせ", 980, "d-zensai", { category: "前菜", ...en("Assorted appetizers") }],
		["ポテトサラダ", 480, "d-potato-salad", { description: "燻製の卵をのせて", ...listed(["egg", "milk"], ["wheat"]) }],
		["だし巻き玉子", 620, "d-dashimaki", { ...listed(["egg", "soybean", "wheat"]), ...en("Rolled dashi omelette") }],
		["冷やしトマト", 380, null, { labels: ["vegan"], allergenStatus: "none", allergens: [], mayContain: [] }],
	],
	焼き物: [
		[
			"焼き鳥の盛り合わせ",
			1080,
			"d-yakitori",
			{ category: "焼き鳥", description: "塩とたれを半分ずつ", labels: ["popular"], ...en("Assorted yakitori") },
		],
		["ねぎま", 190, null],
		["つくね", 220, null, { description: "卵黄をからめてどうぞ", ...listed(["egg", "chicken", "soybean", "wheat"]) }],
		["せせり", 210, null],
		["とりかわ", 170, null],
		["ししとう", 160, null],
	],
	揚げ物: [
		[
			"鶏の唐揚げ",
			680,
			["d-karaage", "d-yakitori", "d-nabe"],
			{
				description: "にんにく醤油に一晩漬けています",
				isSignature: true,
				labels: ["popular"],
				options: [
					{ kind: "size", name: "大盛り（8 個）", priceDelta: 280 },
					{ kind: "addition", name: "タルタルソース", priceDelta: 100 },
				],
				...listed(["chicken", "wheat", "soybean", "egg"]),
				...en("Fried chicken"),
			},
		],
		["いかの一夜干しの天ぷら、すだちと藻塩を添えて", 780, null, { category: "天ぷら" }],
		["フライドポテト", 480, null, { options: [{ kind: "size", name: "小", priceDelta: -150 }] }],
	],
	"ごはん・麺": [
		["焼きおにぎり", 320, "d-onigiri", { description: "2 個" }],
		[
			"鯛の土鍋ごはん",
			1680,
			null,
			{ description: "炊き上がりまで 30 分ほど", labels: ["limited"], serveFromMinute: 1020, serveUntilMinute: 1260 },
		],
		["からすみのパスタ", 1380, "d-pasta"],
	],
	デザート: [["クレームブリュレ", 580, "d-creme-brulee", listed(["egg", "milk"])]],
	飲み物: [
		["生ビール", 580, "d-beer", { ...drink, ...listed(["wheat"]) }],
		["レモンサワー", 460, "d-lemon-sour", { ...drink, labels: ["popular"], ...en("Lemon sour") }],
		["ハイボール", 460, null, drink],
		["ウーロン茶", 320, null, { ...drink, isAlcohol: false }],
	],
};
const LUNCH = {
	定食: [
		["唐揚げ定食", 900, "d-karaage", { priceIncludesTax: false, takeoutPriceAmount: 850 }],
		["刺身定食", 1300, "d-sashimi", { priceIncludesTax: false }],
		["牛ステーキ定食", 1800, "d-steak-frites", { priceIncludesTax: false }],
	],
	追加: [
		["だし巻き玉子", 250, "d-dashimaki", { priceIncludesTax: false }],
		["大盛り", null, null],
	],
};

async function addMenu(kind, name, sections, { publish } = {}) {
	const id = randomUUID();
	await call("POST", "/menus", { id, kind, name, sections: Object.keys(sections) });
	const detail = await call("GET", `/menus/${id}`);
	const items = [];
	for (const section of detail.sections) {
		const added = [];
		for (const [itemName, priceAmount, photo, { category, ...extra } = {}] of sections[section.name]) {
			added.push({
				id: randomUUID(),
				sectionId: section.id,
				name: itemName,
				priceAmount,
				photos: await menuPhotos(photo),
				...(category && { dishCategoryId: await categoryId(category) }),
				...extra,
			});
		}
		await call("POST", `/menus/${id}/items`, { items: added });
		items.push(...added);
	}
	if (publish) await call("POST", `/menus/${id}/publish`, publish);
	return items;
}

const grand = await addMenu("regular", "グランドメニュー", GRAND, { publish: {} });
await addMenu("lunch", "ランチ", LUNCH);
await addMenu(
	"seasonal",
	"冬の鍋",
	{ 鍋: [["牡蠣の土手鍋", 2680, "d-nabe", { priceNote: "2 名様から" }]] },
	{ publish: { publishAtMs: Date.now() + 3 * 86_400_000 } },
);
await call("POST", "/menu-items/stock", { itemIds: [grand[1].id], state: "today" });
if (args.big) {
	const names = ["ねぎま", "つくね", "唐揚げ", "刺身", "冷奴", "枝豆", "焼きそば", "お茶漬け", "酢の物", "玉子焼き"];
	const sections = Object.fromEntries(
		Array.from({ length: 20 }, (_, section) => [
			`区分 ${section + 1}`,
			names.map((name, index) => [`${name} ${section + 1}`, 300 + index * 70 + section * 10, null]),
		]),
	);
	await addMenu("dinner", "品の多いメニュー", sections);
}

const { courses, servicePeriods, seatTypes } = await call("GET", "/courses");
const wanted = [
	{
		name: "おまかせ 8 品コース",
		description: "刺身・焼き鳥・土鍋ごはんまで。苦手なものは予約のときに教えてください。",
		priceAmount: 5500,
		durationMinutes: 120,
		minParty: 2,
		maxParty: 12,
		cutoffDays: 1,
		cutoffMinute: 1260,
		photos: ["d-sashimi", "d-yakitori"],
		translations: { en: { name: "Chef's choice, 8 dishes" } },
	},
	{
		name: "飲み放題つき宴会コース",
		description: "生ビールを含む 30 種が 2 時間飲み放題。",
		priceAmount: 6500,
		durationMinutes: 150,
		minParty: 4,
		maxParty: 40,
		cutoffDays: 3,
		dailyLimit: 40,
		daysOfWeek: [0, 1, 2, 3, 4],
		photos: ["d-nabe"],
	},
];
for (const { photos, ...course } of wanted.filter(({ name }) => !courses.some((row) => row.name === name))) {
	const paths = await Promise.all(photos.map(imagePath));
	await call("POST", "/courses", {
		id: randomUUID(),
		...course,
		imagePaths: paths.filter(Boolean),
		servicePeriodIds: servicePeriods.slice(-1).map((row) => row.id),
		seatTypeIds: seatTypes.slice(0, 1).map((row) => row.id),
	});
}

const PHOTOS = [
	["s-izakaya-out", "exterior", "夕方の店の前"],
	["s-izakaya-in", "interior", "カウンターと奥のテーブル"],
	["s-bistro-in", "interior", null],
];
let cover = null;
for (const [name, kind, caption] of PHOTOS) {
	const bytes = picture(name);
	if (!bytes) continue;
	const { photo } = await call("POST", `/photos?id=${randomUUID()}&kind=${kind}`, bytes, "image/webp");
	if (caption) await call("PATCH", `/photos/${photo.id}`, { caption });
	if (name === "s-izakaya-in") cover = photo;
}
if (cover) await call("PUT", "/photos/cover", { photoId: cover.id, focal: { x: 50, y: 60 } });

const day = 86_400_000;
const NEWS = [
	{
		title: "年末年始の営業について",
		body: "12 月 31 日から 1 月 3 日まで休業します。\n1 月 4 日は 17 時から営業します。",
		from: -1,
		until: 14,
		showsOnBooking: true,
	},
	{ title: "冬限定の鍋を開始しました", body: "2 名様から承ります。", photo: "d-nabe", from: -10, until: 60 },
	{ title: "節分の恵方巻のご予約", body: null, from: 20, until: 41 },
];
for (const { from, until, photo, ...row } of NEWS)
	await call("POST", "/news", {
		id: randomUUID(),
		...row,
		imagePath: await imagePath(photo),
		startsMs: Date.now() + from * day,
		endsMs: Date.now() + until * day,
		isPublished: true,
	});
await call("POST", "/social-accounts", { platform: "instagram", account: "@izakaya_mihon" });
console.log(
	`見本酒場に入れました: メニュー ${args.big ? 4 : 3}、コース ${wanted.length}、写真 ${cover ? PHOTOS.length : 0}、お知らせ ${NEWS.length}`,
);
