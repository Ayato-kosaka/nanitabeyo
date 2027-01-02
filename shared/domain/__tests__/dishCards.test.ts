import assert from "node:assert/strict";
import { test } from "node:test";
import {
	buildDishCards,
	buildPriceList,
	captionOf,
	cardIdOf,
	dishFiltersOf,
	isDrinkCategory,
	matchesFilter,
	toGuestDish,
	type CardMedia,
	type DishCategory,
	type GuestDish,
} from "../dishCards";
import type { MenuItem, ServingSlot } from "../menu";

const TAX = { standard: 1000, food: 800 };
type Categorized = Parameters<typeof toGuestDish>[0];
const item = (extra: Partial<Categorized> = {}): Categorized => ({
	id: "karaage",
	sectionId: null,
	name: "唐揚げ",
	description: null,
	priceAmount: 680,
	lunchPriceAmount: null,
	takeoutPriceAmount: null,
	deliveryPriceAmount: null,
	priceCurrency: "JPY",
	priceIncludesTax: true,
	isAlcohol: false,
	priceNote: null,
	media: [],
	allergenStatus: "unchecked",
	allergens: [],
	mayContain: [],
	allergenCheckedMs: null,
	labels: [],
	isSignature: false,
	stock: "available",
	soldOutSlots: [],
	isPublished: true,
	listedFrom: null,
	listedUntil: null,
	servingSlots: [],
	serveFromMinute: null,
	serveUntilMinute: null,
	translations: {},
	dishCategory: { id: "fried", name: "唐揚げ" },
	options: [],
	sortOrder: 0,
	lockNo: 0,
	...extra,
});
const dish = (id: string, dishCategoryId: string, extra: Partial<GuestDish> = {}): GuestDish => ({
	...toGuestDish(item({ id, name: `料理 ${id}`, dishCategory: { id: dishCategoryId, name: "" } }), { tax: TAX }),
	...extra,
});
const media = (id: string, dishCategoryId: string, extra: Partial<CardMedia> = {}): CardMedia => ({
	id,
	dishId: `d-${dishCategoryId}`,
	dishCategoryId,
	origin: "guest",
	isVideo: true,
	likeCount: 0,
	links: [],
	...extra,
});
const link = (menuItemId: string, sortOrder = 0) => ({ links: [{ menuItemId, sortOrder }] });
const categories = new Map<string, DishCategory>(
	(["fried", "ramen", "beer"] as const).map((id) => [id, { id, name: `種類 ${id}`, isDrink: id === "beer" }]),
);
const ids = (cards: readonly { id: string }[]) => cards.map((card) => card.id);

test("1 枚の単位: 登録した料理ごとに 1 枚、関連付いていない投稿は料理の種類ごとに 1 枚", () => {
	const cards = buildDishCards({
		dishes: [dish("a", "fried"), dish("b", "fried")],
		media: [
			media("photo-a", "fried", { origin: "store", isVideo: false, ...link("a") }),
			media("post-b", "fried", { likeCount: 1, ...link("b") }),
			media("post-1", "fried", { likeCount: 1 }),
			media("post-2", "fried", { likeCount: 5 }),
			media("post-3", "ramen"),
		],
		categories,
	});
	assert.deepEqual(
		cards.map(({ id, name, dish, media }) => [id, name, dish !== null, media.map((one) => one.id)]),
		[
			["item-a", "料理 a", true, ["photo-a"]],
			["item-b", "料理 b", true, ["post-b"]],
			["dish-d-fried", "種類 fried", false, ["post-2", "post-1"]],
			["dish-d-ramen", "種類 ramen", false, ["post-3"]],
		],
	);
});

test("名称・種類が一致しても自動で関連付けない。掲載していない料理に関連付いた投稿は、種類ごとの 1 枚に入れる", () => {
	const cards = buildDishCards({
		dishes: [dish("a", "fried", { name: "種類 fried" })],
		media: [media("post", "fried"), media("post-ended", "fried", link("ended"))],
		categories,
	});
	assert.deepEqual(ids(cards), [cardIdOf.dish("d-fried")]);
	assert.equal(cards[0].dish, null);
	assert.equal(cards[0].media.length, 2);
});

test("表紙: 店舗の素材があれば店舗の先頭、無ければ、関連付いた投稿のうちいいねが最多のもの。店舗が追加した投稿を優先しない", () => {
	const cover = (...own: CardMedia[]) => {
		const [card] = buildDishCards({ dishes: [dish("a", "fried")], media: own, categories });
		return [card.media[0].id, card.media[0].origin];
	};
	const guest = media("guest", "fried", { likeCount: 100, ...link("a") });
	const popular = media("popular", "fried", { likeCount: 200, ...link("a") });
	const added = media("added", "fried", { origin: "added", ...link("a") });
	const second = media("second", "fried", { origin: "store", ...link("a", 1) });
	const first = media("first", "fried", { origin: "store", ...link("a", 0) });
	assert.deepEqual(cover(guest, popular, added, second, first), ["first", "store"]);
	assert.deepEqual(cover(guest, popular, added), ["popular", "guest"]);
	assert.deepEqual(cover(added), ["added", "added"]);
	assert.deepEqual(cover(guest, popular), ["popular", "guest"]);
});

test("並び順: 選択した種類 → いいねの合計 → 店舗の表示順。店舗が追加した投稿と広告は順位の理由にしない", () => {
	const input = {
		dishes: [dish("a", "fried"), dish("b", "ramen")],
		media: [
			media("photo-a", "fried", { origin: "store", ...link("a") }),
			media("post-b", "ramen", { likeCount: 3, ...link("b") }),
			media("post-x", "gyoza"),
			media("post-y", "curry"),
		],
		categories,
	};
	assert.deepEqual(ids(buildDishCards(input)), ["item-b", "item-a", "dish-d-gyoza", "dish-d-curry"]);
	assert.deepEqual(ids(buildDishCards({ ...input, selectedCategoryId: "curry" })), [
		"dish-d-curry",
		"item-b",
		"item-a",
		"dish-d-gyoza",
	]);
});

test("並び順: 同じ種類は続けて並べる。同じ投稿のいいねは、複数の料理に関連付いていても 1 回だけ数える", () => {
	const cards = buildDishCards({
		dishes: [dish("a", "fried"), dish("b", "ramen"), dish("c", "fried")],
		media: [
			media("post", "fried", {
				likeCount: 2,
				links: [
					{ menuItemId: "a", sortOrder: 0 },
					{ menuItemId: "c", sortOrder: 0 },
				],
			}),
			media("post-b", "ramen", { likeCount: 3, ...link("b") }),
			media("post-2", "fried"),
		],
		categories,
	});
	assert.deepEqual(ids(cards), ["item-b", "item-a", "item-c", "dish-d-fried"]);
});

test("並び順: 飲み物は後ろ、売り切れは最後。選択した種類でも変わらない", () => {
	const cards = buildDishCards({
		dishes: [
			dish("sold", "fried", { isSoldOut: true }),
			dish("beer", "beer", { isDrink: true }),
			dish("a", "fried"),
			dish("b", "ramen"),
		],
		media: ["sold", "beer", "a", "b"].map((id) =>
			media(`post-${id}`, id === "beer" ? "beer" : id === "b" ? "ramen" : "fried", {
				likeCount: id === "beer" || id === "sold" ? 99 : 0,
				...link(id),
			}),
		),
		categories,
		selectedCategoryId: "beer",
	});
	assert.deepEqual(ids(cards), ["item-a", "item-b", "item-beer", "item-sold"]);
	assert.equal(cards[3].isSoldOut, true);
	// 関連付いていない投稿は、料理の種類から飲み物と判定する
	const [post] = buildDishCards({ dishes: [], media: [media("p", "beer")], categories });
	assert.equal(post.isDrink, true);
	assert.equal(isDrinkCategory({ id: "Q44", tags: ["Q2095", "Q40050"] }), true);
	assert.equal(isDrinkCategory({ id: "Q1", tags: ["Q2095"] }), false);
});

test("価格: 税込。サイズで異なる場合は最も低い価格に «〜»、時価は金額なし", () => {
	const price = (extra: Partial<MenuItem>) => {
		const { amount, isFrom, note } = toGuestDish(item(extra as Partial<Categorized>), { tax: TAX }).price;
		return [amount, isFrom, note];
	};
	const size = (priceDelta: number) => ({ kind: "size" as const, name: "", priceDelta, servingSlot: null });
	assert.deepEqual(price({}), [680, false, null]);
	assert.deepEqual(price({ priceAmount: 1000, priceIncludesTax: false }), [1100, false, null]);
	assert.deepEqual(price({ options: [size(0), size(200)] }), [680, true, null]);
	assert.deepEqual(price({ options: [size(0), size(-100)] }), [580, true, null]);
	assert.deepEqual(price({ options: [size(-100)], priceAmount: 1000, priceIncludesTax: false }), [990, true, null]);
	assert.deepEqual(price({ options: [{ ...size(100), kind: "addition" }] }), [680, false, null]);
	assert.deepEqual(price({ priceAmount: null, priceNote: "時価" }), [null, false, "時価"]);
});

test("昼と夜の価格: 異なる場合だけ両方を返す。昼だけの料理は昼の価格、時間帯を限ったサイズはその時間帯だけに使う", () => {
	const price = (extra: Partial<MenuItem>, pausedSlots: readonly ServingSlot[] = []) => {
		const { amount, isFrom, lunch } = toGuestDish(item(extra as Partial<Categorized>), { tax: TAX, pausedSlots }).price;
		return { amount, isFrom, lunch };
	};
	const prices = { priceAmount: 1280, lunchPriceAmount: 980 };
	assert.deepEqual(price({}), { amount: 680, isFrom: false, lunch: null });
	assert.deepEqual(price(prices), { amount: 1280, isFrom: false, lunch: { amount: 980, isFrom: false } });
	assert.deepEqual(price({ ...prices, priceIncludesTax: false }), {
		amount: 1408,
		isFrom: false,
		lunch: { amount: 1078, isFrom: false },
	});
	assert.deepEqual(price({ ...prices, servingSlots: ["lunch"] }), { amount: 980, isFrom: false, lunch: null });
	// 店舗が昼の提供を止めている間は、夜の価格だけを表示する
	assert.deepEqual(price(prices, ["lunch"]), { amount: 1280, isFrom: false, lunch: null });
	const lunchSize = { kind: "size" as const, name: "小盛", priceDelta: -100, servingSlot: "lunch" as const };
	assert.deepEqual(price({ options: [lunchSize] }), {
		amount: 680,
		isFrom: false,
		lunch: { amount: 580, isFrom: true },
	});
});

test("店舗が昼の提供を止めている間は、昼だけで選べるサイズ・追加を表示しない。価格の計算にも使わない", () => {
	const option = (name: string, kind: "size" | "addition", servingSlot: ServingSlot | null) => ({
		kind,
		name,
		priceDelta: kind === "size" ? -100 : 150,
		servingSlot,
	});
	const options = [option("小盛", "size", "lunch"), option("ご飯セット", "addition", "lunch"), option("レモン", "addition", null)];
	const shown = (pausedSlots: readonly ServingSlot[]) => {
		const dish = toGuestDish(item({ options }), { tax: TAX, pausedSlots });
		return [dish.options.map(({ name }) => name), dish.price.amount, dish.price.lunch];
	};
	assert.deepEqual(shown([]), [["小盛", "ご飯セット", "レモン"], 680, { amount: 580, isFrom: true }]);
	assert.deepEqual(shown(["lunch"]), [["レモン"], 680, null]);
	assert.deepEqual(shown(["dinner"]), [["小盛", "ご飯セット", "レモン"], 580, null]);
});

test("売り切れ: 昼だけの売り切れでは、料理を売り切れとして表示しない。昼だけの料理は売り切れになる", () => {
	const sold = (extra: Partial<MenuItem>, pausedSlots: readonly ServingSlot[] = []) => {
		const shown = toGuestDish(item(extra as Partial<Categorized>), { tax: TAX, pausedSlots });
		return [shown.isSoldOut, shown.soldOutSlots];
	};
	assert.deepEqual(sold({ soldOutSlots: ["lunch"] }), [false, ["lunch"]]);
	assert.deepEqual(sold({ soldOutSlots: ["lunch"] }, ["dinner"]), [true, ["lunch"]]);
	assert.deepEqual(sold({ soldOutSlots: ["lunch"], servingSlots: ["lunch"], stock: "today" }), [true, ["lunch"]]);
	assert.deepEqual(sold({ stock: "until_back" }), [true, []]);
	const [card] = buildDishCards({
		dishes: [dish("a", "fried", { soldOutSlots: ["lunch"] })],
		media: [media("photo", "fried", { origin: "store", ...link("a") })],
		categories,
	});
	assert.deepEqual([card.isSoldOut, card.soldOutSlots], [false, ["lunch"]]);
});

test("お客様への表示: 翻訳・売り切れ・飲み物・差額の税込", () => {
	const shown = toGuestDish(
		item({
			translations: { en: { name: "Fried chicken" } },
			stock: "today",
			isAlcohol: true,
			priceIncludesTax: false,
			options: [{ kind: "size", name: "小", priceDelta: -100, servingSlot: null }],
		}),
		{ tax: TAX, language: "en" },
	);
	assert.deepEqual([shown.name, shown.isSoldOut, shown.isDrink], ["Fried chicken", true, true]);
	assert.deepEqual(shown.options, [{ kind: "size", name: "小", priceDelta: -110, servingSlot: null }]);
});

test("再生中の表示: 店舗が登録した写真・動画だけに価格を付ける。投稿は、店舗が追加したものを含めて価格を付けず、関連付いていれば料理名、無ければ種類名", () => {
	const linked = dish("a", "fried");
	assert.deepEqual(captionOf({ origin: "store" }, linked, "唐揚げ"), { name: "料理 a", price: linked.price });
	assert.deepEqual(captionOf({ origin: "added" }, linked, "唐揚げ"), { name: "料理 a", price: null });
	assert.deepEqual(captionOf({ origin: "guest" }, linked, "唐揚げ"), { name: "料理 a", price: null });
	assert.deepEqual(captionOf({ origin: "guest" }, null, "唐揚げ"), { name: "唐揚げ", price: null });
});

test("価格の一覧: 写真も投稿も無い料理だけを、見出しごとに並べる", () => {
	const items = [
		{ id: "a", sectionId: "s1", sortOrder: 0 },
		{ id: "b", sectionId: "s1", sortOrder: 1 },
		{ id: "c", sectionId: null, sortOrder: 0 },
	];
	const sections = [
		{ id: "s1", name: "揚げ物", translations: { en: { name: "Fried" } }, sortOrder: 0 },
		{ id: "s2", name: "空", translations: {}, sortOrder: 1 },
	];
	const dishes = items.map(({ id }) => dish(id, "fried"));
	const list = buildPriceList(sections, items, dishes, [{ id: cardIdOf.item("a") }], "en");
	assert.deepEqual(
		list.map((group) => [group.name, ids(group.dishes)]),
		[
			[null, ["c"]],
			["Fried", ["b"]],
		],
	);
});

test("絞り込み: 時間帯が 2 種類以上か、飲み物がある場合だけ。終日の料理はランチとディナーの両方に含める", () => {
	const lunch = dish("l", "fried", { servingSlots: ["lunch"] });
	const allDay = dish("a", "fried");
	const drink = dish("d", "beer", { isDrink: true });
	assert.deepEqual(dishFiltersOf([allDay]), []);
	assert.deepEqual(dishFiltersOf([lunch]), []);
	assert.deepEqual(dishFiltersOf([lunch, allDay]), ["lunch", "dinner"]);
	assert.deepEqual(dishFiltersOf([allDay, drink]), ["drink"]);
	assert.deepEqual(dishFiltersOf([drink]), []);
	assert.deepEqual(dishFiltersOf([allDay], [{ servingSlots: [], isDrink: true }]), ["drink"]);
	assert.deepEqual(
		[allDay, lunch, drink].map((one) => [matchesFilter(one, "lunch"), matchesFilter(one, "dinner")]),
		[
			[true, true],
			[true, false],
			[true, true],
		],
	);
	assert.equal(matchesFilter(drink, "drink") && !matchesFilter(allDay, "drink"), true);
});
