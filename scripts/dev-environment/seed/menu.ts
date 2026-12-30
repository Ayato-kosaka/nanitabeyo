/** #2197 3 店舗の料理。写真の名前は見本の写真（AI の生成画像）のもの。photos.ts が後から登録する */
import type { ServingSlot } from "@shared/domain/menu";
import { seedId } from "./ids";
import type { Shop } from "./shops";

export type SeedItem = {
	name: string;
	price: number | null;
	/** 料理の種類を探す言葉。先に見つかったものを使う。省略時は名前。null は未設定のままにする */
	category?: readonly string[] | null;
	/** 省略時は終日 */
	servingSlots?: readonly ServingSlot[];
	/** 省略時は公開中。draft は非公開、upcoming は掲載の開始前、ended は掲載期間の終了後 */
	state?: "draft" | "upcoming" | "ended";
	photo?: string;
	description?: string;
	en?: string;
	labels?: string[];
	allergens?: string[];
	/** 含まないと確かめた */
	hasNoAllergens?: boolean;
	isAlcohol?: boolean;
	isSignature?: boolean;
	isSoldOut?: boolean;
	priceNote?: string;
	takeoutPrice?: number;
};

/** 見本の写真がある 14 品。店舗ごとに価格と組み合わせを変えて使う */
export const DISHES = {
	sashimi: {
		name: "刺身の盛り合わせ",
		price: 1480,
		category: ["刺身", "刺し身", "お造り"],
		photo: "d-sashimi",
		description: "その日に入った魚を 5 種",
		en: "Assorted sashimi",
		isSignature: true,
		labels: ["recommended"],
	},
	yakitori: {
		name: "焼き鳥の盛り合わせ",
		price: 1080,
		category: ["焼き鳥", "焼鳥"],
		photo: "d-yakitori",
		description: "塩とたれを半分ずつ",
		en: "Assorted yakitori",
		labels: ["popular"],
		allergens: ["chicken", "soybean", "wheat"],
	},
	karaage: {
		name: "鶏の唐揚げ",
		price: 680,
		category: ["唐揚げ", "からあげ", "鶏の唐揚げ"],
		photo: "d-karaage",
		description: "にんにく醤油に一晩漬けています",
		en: "Fried chicken",
		labels: ["popular"],
		allergens: ["chicken", "wheat", "soybean", "egg"],
		takeoutPrice: 650,
	},
	nabe: {
		name: "鶏とつくねの寄せ鍋",
		price: 2480,
		category: ["寄せ鍋", "鍋料理", "鍋"],
		photo: "d-nabe",
		description: "〆は雑炊かうどん",
		en: "Chicken hot pot",
		priceNote: "2 名様から",
	},
	motsu: {
		name: "もつ煮込み",
		price: 580,
		category: ["もつ煮込み", "もつ煮", "煮込み"],
		photo: "d-motsu-nikomi",
		description: "味噌で 6 時間",
		en: "Stewed offal",
		allergens: ["soybean", "wheat", "pork"],
	},
	potato: {
		name: "ポテトサラダ",
		price: 480,
		photo: "d-potato-salad",
		description: "燻製の卵をのせて",
		en: "Potato salad",
		allergens: ["egg", "milk"],
	},
	dashimaki: {
		name: "だし巻き玉子",
		price: 620,
		category: ["だし巻き卵", "だし巻き玉子", "卵焼き"],
		photo: "d-dashimaki",
		en: "Rolled dashi omelette",
		allergens: ["egg", "soybean", "wheat"],
	},
	onigiri: {
		name: "焼きおにぎり",
		price: 320,
		photo: "d-onigiri",
		description: "2 個",
		en: "Grilled rice balls",
		allergens: ["soybean", "wheat"],
	},
	beer: {
		name: "生ビール",
		price: 580,
		category: ["ビール"],
		photo: "d-beer",
		en: "Draft beer",
		isAlcohol: true,
		allergens: ["wheat"],
	},
	sour: {
		name: "レモンサワー",
		price: 460,
		category: ["レモンサワー", "サワー", "チューハイ"],
		photo: "d-lemon-sour",
		en: "Lemon sour",
		isAlcohol: true,
		hasNoAllergens: true,
		labels: ["popular"],
	},
	zensai: {
		name: "前菜の盛り合わせ",
		price: 1380,
		category: ["前菜", "オードブル"],
		photo: "d-zensai",
		description: "季節の 5 種",
		en: "Assorted appetizers",
	},
	steak: {
		name: "ステーキ・フリット",
		price: 2980,
		category: ["ステーキ・フリット", "ステーキフリット", "ステーキ"],
		photo: "d-steak-frites",
		description: "赤身の肉 200 グラム。焼き加減を聞きます",
		en: "Steak frites",
		isSignature: true,
		labels: ["recommended"],
		allergens: ["beef", "milk"],
	},
	pasta: {
		name: "からすみのパスタ",
		price: 1680,
		category: ["パスタ", "スパゲッティ"],
		photo: "d-pasta",
		en: "Bottarga pasta",
		allergens: ["wheat", "egg"],
	},
	brulee: {
		name: "クレームブリュレ",
		price: 680,
		photo: "d-creme-brulee",
		en: "Crème brûlée",
		allergens: ["egg", "milk"],
	},
} as const satisfies Record<string, SeedItem>;
const tea: SeedItem = {
	name: "ウーロン茶",
	price: 320,
	category: ["ウーロン茶", "烏龍茶", "お茶"],
	en: "Oolong tea",
	hasNoAllergens: true,
};

const dinner = (item: SeedItem): SeedItem => ({ ...item, servingSlots: ["dinner"] });
const lunch = (item: SeedItem): SeedItem => ({ ...item, servingSlots: ["lunch"] });

/** 見出し → 料理。料理名は店舗の中で重複させない（itemId が料理名から決まる） */
export const MENUS: Readonly<Record<Shop["key"], Readonly<Record<string, readonly SeedItem[]>>>> = {
	izakaya: {
		おすすめ: [
			DISHES.sashimi,
			{ name: "本日の焼き魚", price: null, category: ["焼き魚"], priceNote: "時価" },
			DISHES.motsu,
			DISHES.nabe,
		],
		焼き物: [
			DISHES.yakitori,
			{ name: "ねぎま", price: 190, category: ["ねぎま", "焼き鳥", "焼鳥"] },
			{
				name: "つくね",
				price: 220,
				category: ["つくね", "焼き鳥", "焼鳥"],
				allergens: ["egg", "chicken", "soybean", "wheat"],
			},
			{
				name: "ししとう",
				price: 160,
				category: ["ししとう", "焼き鳥", "焼鳥"],
				hasNoAllergens: true,
				labels: ["vegan"],
			},
		],
		"一品・揚げ物": [
			DISHES.karaage,
			DISHES.potato,
			DISHES.dashimaki,
			{
				name: "冷やしトマト",
				price: 380,
				category: ["冷やしトマト", "サラダ"],
				hasNoAllergens: true,
				labels: ["vegan"],
				isSoldOut: true,
			},
		],
		ごはん: [DISHES.onigiri],
		期間限定: [
			{
				name: "七草の土鍋ごはん",
				price: 1680,
				category: ["土鍋ご飯", "炊き込みご飯", "釜飯"],
				labels: ["limited"],
				description: "炊き上がりまで 30 分ほど",
				state: "upcoming",
			},
			{
				name: "きのこの天ぷら",
				price: 780,
				category: ["天ぷら"],
				labels: ["limited"],
				state: "ended",
			},
			{
				name: "牡蠣の土手鍋",
				price: 2680,
				category: ["土手鍋", "寄せ鍋", "鍋"],
				priceNote: "2 名様から",
				state: "draft",
			},
			{ name: "店長のおまかせ小鉢", price: 450, category: null, state: "draft" },
		],
		飲み物: [DISHES.beer, DISHES.sour, tea],
	},
	bistro: {
		プレート: [
			lunch({ ...DISHES.steak, name: "ステーキプレート", price: 2200 }),
			lunch({ ...DISHES.pasta, name: "日替わりのパスタ", price: 1500 }),
		],
		前菜: [dinner(DISHES.zensai), { ...DISHES.potato, price: 780 }],
		メイン: [
			dinner(DISHES.steak),
			dinner(DISHES.pasta),
			dinner({
				name: "本日の魚のポワレ",
				price: null,
				category: ["ポワレ", "魚料理", "ムニエル"],
				priceNote: "お尋ねください",
			}),
		],
		デザート: [DISHES.brulee],
		飲み物: [
			{
				name: "グラスワイン（赤・白）",
				price: 900,
				category: ["ワイン"],
				en: "Wine by the glass",
				isAlcohol: true,
				hasNoAllergens: true,
			},
			{ ...DISHES.beer, price: 800 },
		],
	},
	hall: {
		大皿: [
			{ ...DISHES.karaage, name: "鶏の唐揚げ（大皿）", price: 1980, takeoutPrice: 1900 },
			dinner({ ...DISHES.sashimi, price: 2480 }),
			dinner(DISHES.nabe),
		],
		一品: [DISHES.dashimaki, DISHES.motsu, DISHES.yakitori],
		食事: [lunch({ ...DISHES.onigiri, name: "焼きおにぎり定食", price: 980 })],
		飲み物: [DISHES.beer, DISHES.sour, tea],
	},
};
/** 店の写真（入口・店内）。1 枚目が表紙 */
export const STORE_PHOTOS: Readonly<Record<Shop["key"], readonly { photo: string; kind: string }[]>> = {
	izakaya: [
		{ photo: "s-izakaya-in", kind: "interior" },
		{ photo: "s-izakaya-out", kind: "exterior" },
	],
	bistro: [{ photo: "s-bistro-in", kind: "interior" }],
	hall: [{ photo: "s-izakaya-in", kind: "interior" }],
};

type Key = Pick<Shop, "key">;
export const itemId = (shop: Key, name: string): string => seedId(`${shop.key}:menu-item:${name}`);
export const sectionId = (shop: Key, name: string): string => seedId(`${shop.key}:menu-section:${name}`);
