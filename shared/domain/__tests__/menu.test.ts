import assert from "node:assert/strict";
import { test } from "node:test";
import {
	changePrice,
	changeStorePrices,
	groupItems,
	guestPrice,
	listingOf,
	localized,
	parsePastedMenu,
	priceAt,
	servedSlots,
	stockColumns,
	stockOf,
	toStorePrices,
	type MenuItem,
	type MenuSection,
} from "../menu";
import { parseStoreImagePath, storeImageOf, storeImagePath, withFocal } from "../storeImage";

const TAX = { standard: 1000, food: 800 };
const item = (extra: Partial<MenuItem> = {}): MenuItem => ({
	id: "a",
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
	dishCategory: null,
	options: [],
	sortOrder: 0,
	lockNo: 0,
	...extra,
});

test("お客様に表示する価格は税込。持ち帰りは軽減税率、酒類は標準税率", () => {
	const excluded = { priceIncludesTax: false, isAlcohol: false };
	assert.equal(guestPrice(1000, { ...excluded, priceIncludesTax: true }, "takeout", TAX), 1000);
	assert.equal(guestPrice(1000, excluded, "store", TAX), 1100);
	assert.equal(guestPrice(1000, excluded, "takeout", TAX), 1080);
	assert.equal(guestPrice(1000, { ...excluded, isAlcohol: true }, "delivery", TAX), 1100);
	// 1 円に満たない端数は切り捨てる
	assert.equal(guestPrice(999, excluded, "store", TAX), 1098);
	assert.equal(guestPrice(null, excluded, "store", TAX), null);
});

test("まとめて値上げは、決めた単位へ丸める。価格の無い料理には価格を付けない", () => {
	assert.equal(changePrice(680, { kind: "rate", bp: 1000 }, 10), 750);
	assert.equal(changePrice(680, { kind: "rate", bp: -500 }, 10), 650);
	assert.equal(changePrice(680, { kind: "add", amount: 50 }), 730);
	assert.equal(changePrice(30, { kind: "add", amount: -50 }), 0);
	assert.equal(changePrice(null, { kind: "rate", bp: 1000 }), null);
	assert.equal(changePrice(null, { kind: "set", amount: 500 }), 500);
});

test("«今日だけ» の売り切れは営業日が変わると戻り、«戻すまで» は残る", () => {
	const allDay = { servingSlots: [] };
	const stored = { lunchSoldOutOn: null, dinnerSoldOutOn: null, ...allDay };
	const after = (...change: Parameters<typeof stockColumns>) => {
		const { isAvailable, lunchSoldOutOn = null, dinnerSoldOutOn = null } = stockColumns(...change);
		return { ...stored, isAvailable, lunchSoldOutOn, dinnerSoldOutOn };
	};
	const today = after("today", "2026-12-24");
	assert.deepEqual(stockOf(today, "2026-12-24"), { stock: "today", soldOutSlots: ["lunch", "dinner"] });
	assert.deepEqual(stockOf(today, "2026-12-25"), { stock: "available", soldOutSlots: [] });
	const untilBack = after("until_back", "2026-12-24");
	assert.equal(stockOf(untilBack, "2027-01-01").stock, "until_back");
	const available = after("available", "2026-12-24");
	assert.equal(stockOf(available, "2026-12-24").stock, "available");
});

test("«昼だけ» の売り切れ: 夜も提供する料理は売り切れとしない。昼だけの料理は売り切れになる", () => {
	// 指定していない時間帯は変えない
	assert.deepEqual(stockColumns("today", "2026-12-24", "lunch"), {
		isAvailable: true,
		lunchSoldOutOn: "2026-12-24",
		dinnerSoldOutOn: undefined,
	});
	assert.deepEqual(stockColumns("available", "2026-12-24", "dinner"), {
		isAvailable: true,
		lunchSoldOutOn: undefined,
		dinnerSoldOutOn: null,
	});
	const lunch = { isAvailable: true, lunchSoldOutOn: "2026-12-24", dinnerSoldOutOn: null };
	assert.deepEqual(stockOf({ ...lunch, servingSlots: [] }, "2026-12-24"), {
		stock: "available",
		soldOutSlots: ["lunch"],
	});
	assert.deepEqual(stockOf({ ...lunch, servingSlots: ["lunch"] }, "2026-12-24"), {
		stock: "today",
		soldOutSlots: ["lunch"],
	});
	// 提供していない時間帯の売り切れは数えない
	assert.deepEqual(stockOf({ ...lunch, servingSlots: ["dinner"] }, "2026-12-24"), {
		stock: "available",
		soldOutSlots: [],
	});
});

test("提供する時間帯: 空の一覧は昼と夜の両方。店舗が全体を止めている時間帯は除く", () => {
	assert.deepEqual(servedSlots([]), ["lunch", "dinner"]);
	assert.deepEqual(servedSlots([], ["lunch"]), ["dinner"]);
	assert.deepEqual(servedSlots(["lunch"], ["lunch"]), []);
});

test("昼と夜の価格: 昼の価格が無い料理は、昼も同じ価格。夜と同じ昼の価格は保存しない", () => {
	const both = toStorePrices(980, 1280);
	assert.deepEqual(both, { priceAmount: 1280, lunchPriceAmount: 980 });
	assert.deepEqual([priceAt(both, "lunch"), priceAt(both, "dinner")], [980, 1280]);
	const same = toStorePrices(980, 980);
	assert.deepEqual(same, { priceAmount: 980, lunchPriceAmount: null });
	assert.deepEqual([priceAt(same, "lunch"), priceAt(same, "dinner")], [980, 980]);
});

test("まとめて値上げは、昼の価格も同じ規則で変える (番号 65・146・153)", () => {
	const raise = { kind: "rate" as const, bp: 1000 };
	assert.deepEqual(changeStorePrices({ priceAmount: 1280, lunchPriceAmount: 980 }, raise, 10), {
		priceAmount: 1410,
		lunchPriceAmount: 1080,
	});
	assert.deepEqual(changeStorePrices({ priceAmount: 1000, lunchPriceAmount: null }, raise), {
		priceAmount: 1100,
		lunchPriceAmount: null,
	});
	assert.deepEqual(changeStorePrices({ priceAmount: 1280, lunchPriceAmount: 980 }, { kind: "set", amount: 1000 }), {
		priceAmount: 1000,
		lunchPriceAmount: null,
	});
});

test("掲載中か: 公開中で、店舗の営業日が掲載期間に入っている（開始日と終了日を含む）", () => {
	const item = { isPublished: true, listedFrom: "2026-12-24", listedUntil: "2026-12-26" };
	assert.deepEqual(
		["2026-12-23", "2026-12-24", "2026-12-26", "2026-12-27"].map((date) => listingOf(item, date)),
		["upcoming", "listed", "listed", "ended"],
	);
	assert.equal(listingOf({ ...item, isPublished: false }, "2026-12-24"), "unpublished");
	assert.equal(listingOf({ ...item, listedFrom: null, listedUntil: null }, "2030-01-01"), "listed");
});

test("見出しへの分け方: 見出しの無い料理が先頭。削除された見出しを参照する料理も除かない", () => {
	const sections: MenuSection[] = [
		{ id: "s2", name: "飲み物", translations: {}, sortOrder: 1 },
		{ id: "s1", name: "揚げ物", translations: {}, sortOrder: 0 },
	];
	const groups = groupItems(sections, [
		item({ id: "1", sectionId: "s1", sortOrder: 2 }),
		item({ id: "2", sectionId: "s1", sortOrder: 1 }),
		item({ id: "4", sectionId: "gone" }),
	]);
	assert.deepEqual(
		groups.map((group) => [group.section?.name ?? null, group.items.map(({ id }) => id)]),
		[
			[null, ["4"]],
			["揚げ物", ["2", "1"]],
			["飲み物", []],
		],
	);
});

test("翻訳の無い言語は日本語で表示する", () => {
	const dish = { name: "烏賊", description: "塩焼き", translations: { en: { name: "Squid" } } };
	assert.deepEqual(localized(dish, "en"), { name: "Squid", description: "塩焼き" });
	assert.deepEqual(localized(dish, "fr"), { name: "烏賊", description: "塩焼き" });
});

test("貼り付けた文字を、見出しと料理に分ける", () => {
	const text = [
		"【焼き物】",
		"ねぎま　１８０円",
		"つくね…￥220",
		"■ 飲み物",
		"生ビール(中) 580",
		"獺祭 1合 1,200円(税込)",
		"モルツ2",
		"本日の刺身",
		"",
		"10種盛り 1480",
	].join("\n");
	assert.deepEqual(parsePastedMenu(text), [
		{ kind: "section", name: "焼き物" },
		{ kind: "item", name: "ねぎま", price: 180 },
		{ kind: "item", name: "つくね", price: 220 },
		{ kind: "section", name: "飲み物" },
		{ kind: "item", name: "生ビール(中)", price: 580 },
		{ kind: "item", name: "獺祭 1合", price: 1200 },
		{ kind: "item", name: "モルツ2", price: null },
		{ kind: "item", name: "本日の刺身", price: null },
		{ kind: "item", name: "10種盛り", price: 1480 },
	]);
});

test("画像の置き場所とピント位置を 1 本の文字で持つ", () => {
	const directory = "dev/store-media/00000000-0000-4000-8000-000000000011/00000000-0000-4000-8000-000000000099";
	const path = storeImagePath(directory, { x: 20.4, y: 130 });
	assert.equal(path, `${directory}/x20y100`);
	assert.deepEqual(parseStoreImagePath(withFocal(path, { x: 0, y: 7 }))?.focal, { x: 0, y: 7 });
	assert.equal(
		storeImageOf(path, "https://cdn.example.com")?.thumbUrl,
		`https://cdn.example.com/${directory}/thumb.webp`,
	);
	for (const broken of [null, "", "https://example.com/a.jpg", `${directory}/../x1y1`]) {
		assert.equal(storeImageOf(broken, "https://cdn.example.com"), null);
	}
});
