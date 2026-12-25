import assert from "node:assert/strict";
import { test } from "node:test";
import {
	changePrice,
	groupItems,
	guestPrice,
	listingOf,
	localized,
	parsePastedMenu,
	stockColumns,
	stockOf,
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
	const today = stockColumns("today", "2026-12-24");
	assert.equal(stockOf(today, "2026-12-24"), "today");
	assert.equal(stockOf(today, "2026-12-25"), "available");
	assert.equal(stockOf(stockColumns("until_back", "2026-12-24"), "2027-01-01"), "until_back");
	assert.equal(stockOf(stockColumns("available", "2026-12-24"), "2026-12-24"), "available");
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
