import assert from "node:assert/strict";
import test from "node:test";
import { menuSheet, toCsv, type MenuExportRow } from "../export";
import { convertMenus, type ImportedMenuItem, type MenuConvertOptions } from "../menus";
import { planMenuImport, type ExistingMenuItem, type MenuPlanInput } from "../planMenus";
import { toPreviousRows } from "../plan";
import { codes, open } from "./helpers";

const menus = (csv: string, options: MenuConvertOptions = {}) => {
	const { table, map } = open(csv, "menus");
	return { table, map, rows: convertMenus(table, map, options) };
};
const plan = (csv: string, more: Partial<MenuPlanInput> = {}) => {
	const { table, map, rows } = menus(csv);
	const made = planMenuImport({ counts: table.counts, map, rows, existing: [], ...more });
	assert.ok(made.summary.isBalanced, JSON.stringify(made.summary));
	return made;
};

const DIRTY = [
	"区分,品名,価格,説明,アレルギー",
	'前菜,季節のサラダ,"¥880",旬の野菜,"卵、乳"',
	",見本の盛り合わせ,1200円〜,,醤油",
	"■焼き物,,,,",
	",地鶏の塩焼き,並 800円 / 大 1000円,,なし",
	"ドリンク,,,,",
	"日本酒,見本の酒（一合）,900,,",
	"デザート,日本酒のゼリー,500,,",
	"本日の魚,お造り,時価,,えび",
	",名前だけ,,,",
].join("\n");

test("汚いメニューの表: 区分の引き継ぎ・見出しの行・大きさ・時価・酒を読む", () => {
	const { rows } = menus(DIRTY);
	assert.deepEqual(
		rows.map(({ record, skipReason }) => (record ? [record.sectionName, record.name, record.priceAmount] : skipReason)),
		[
			["前菜", "季節のサラダ", 880],
			["前菜", "見本の盛り合わせ", 1200],
			"heading",
			["焼き物", "地鶏の塩焼き", 800],
			"heading",
			["日本酒", "見本の酒(一合)", 900],
			["デザート", "日本酒のゼリー", 500],
			["本日の魚", "お造り", null],
			["本日の魚", "名前だけ", null],
		],
	);
	assert.deepEqual(rows[3].record?.sizes, [
		{ name: "並", priceDelta: 0 },
		{ name: "大", priceDelta: 200 },
	]);
	assert.equal(rows[7].record?.priceNote, "時価");
	assert.deepEqual(
		rows.map(({ record }) => record?.isAlcohol ?? null),
		[false, false, null, false, null, true, false, false, false],
	);
	assert.ok(codes(rows[5], "check").includes("alcohol_guessed"));
	assert.ok(codes(rows[1], "check").includes("price_range"));
	assert.ok(codes(rows[8], "check").includes("price_missing"));
	assert.ok(
		rows.every(({ record }) => record === null || record.priceIncludesTax === null),
		"税の扱いは店に聞く",
	);
});

test("ほかの表のアレルギーは候補に置き、確定にしない。«なし» も知らない言葉も確かめてもらう", () => {
	const { rows } = menus(DIRTY);
	const [salad, platter, , chicken] = rows;
	assert.deepEqual(
		[salad.record?.allergenStatus, salad.record?.allergens, salad.record?.allergenCandidates],
		["unchecked", [], ["egg", "milk"]],
	);
	assert.deepEqual(
		codes(platter, "check").filter((code) => code.startsWith("allergen")),
		["allergen_unknown"],
	);
	assert.equal(chicken.record?.allergenStatus, "unchecked");
	assert.ok(codes(chicken, "check").includes("allergen_needs_confirm"));
});

test("税は、欄 → 見出し → 店の答え、の順に決める", () => {
	const tax = (csv: string, options?: MenuConvertOptions) =>
		menus(csv, options).rows.map(({ record }) => record?.priceIncludesTax);
	assert.deepEqual(tax("品名,価格（税込）\nサラダ,880\n"), [true]);
	assert.deepEqual(tax("品名,税抜価格\nサラダ,880\nスープ,500円（税込）\n"), [false, true]);
	assert.deepEqual(tax("品名,価格,税区分\nサラダ,880,外税\nスープ,500,内税\n"), [false, true]);
	assert.deepEqual(tax("品名,価格\nサラダ,880\n", { priceIncludesTax: true }), [true]);
	assert.deepEqual(tax("品名,価格,税込\nサラダ,880,○\nスープ,500,×\n"), [true, false]);
	// 2 列あるときは、客に見せる税込の方を取る
	const [both] = menus("品名,税抜,税込\nサラダ,800,880\n").rows;
	assert.deepEqual([both.record?.priceAmount, both.record?.priceIncludesTax], [880, true]);
});

const ITEM: MenuExportRow = {
	id: "i1",
	menuName: "ディナー",
	sectionName: "前菜",
	name: "季節のサラダ",
	nameEn: "Seasonal salad",
	description: "旬の野菜。\n毎日変わります",
	descriptionEn: null,
	priceAmount: 880,
	takeoutPriceAmount: 860,
	deliveryPriceAmount: null,
	priceIncludesTax: true,
	priceNote: null,
	isAlcohol: false,
	allergenStatus: "listed",
	allergens: ["egg", "milk"],
	mayContain: ["shrimp"],
	labels: ["人気", "=危ない印"],
	isSignature: true,
	isHidden: false,
	sizes: [
		{ name: "並", priceDelta: 0 },
		{ name: "小", priceDelta: -200 },
	],
};
const ITEMS: MenuExportRow[] = [
	ITEM,
	{
		...ITEM,
		id: "i2",
		name: "お造り",
		priceAmount: null,
		priceNote: "時価",
		sizes: [],
		allergenStatus: "none",
		allergens: [],
		mayContain: [],
		labels: [],
		isHidden: true,
	},
	{
		...ITEM,
		id: "i3",
		menuName: "ドリンク",
		sectionName: "日本酒",
		name: "見本の酒",
		isAlcohol: true,
		sizes: [],
		allergenStatus: "unchecked",
		allergens: [],
		mayContain: [],
		nameEn: null,
	},
];
const csvOf = (items: readonly MenuExportRow[]) => {
	const { headers, rows } = menuSheet(items);
	return toCsv(headers, rows);
};
const asExisting = (items: readonly MenuExportRow[]): ExistingMenuItem[] =>
	items.map((item, sortOrder): ExistingMenuItem => ({ ...item, itemId: item.id, allergenCandidates: [], sortOrder }));

test("書き出したメニューをそのまま取り込むと、何も変わらない（アレルギーの確認・大きさ・英語も）", () => {
	const { rows } = menus(csvOf(ITEMS));
	const { itemId: _i, sortOrder: _s, allergenCandidates, ...back } = rows[0].record as ImportedMenuItem;
	const { id: _id, ...original } = ITEM;
	assert.deepEqual(back, original);
	assert.deepEqual(allergenCandidates, []);
	const made = plan(csvOf(ITEMS), { existing: asExisting(ITEMS) });
	assert.deepEqual(
		made.actions.map((action) => [action.type, "patch" in action ? action.patch : null]),
		[
			["unchanged", null],
			["unchanged", null],
			["unchanged", null],
		],
	);
});

test("書き出しを直して戻すと、直した所だけ変わる。消した行の品は消さない", () => {
	const edited = [
		{
			...ITEMS[0],
			name: "旬のサラダ",
			priceAmount: 980,
			sizes: [
				{ name: "並", priceDelta: 0 },
				{ name: "小", priceDelta: -200 },
			],
		},
		ITEMS[1],
	];
	const made = plan(csvOf(edited), { existing: asExisting(ITEMS) });
	const [salad, sashimi] = made.actions;
	assert.ok(salad.type === "update" && sashimi.type === "unchanged");
	assert.deepEqual(salad.patch, { name: "旬のサラダ", priceAmount: 980 });
	assert.deepEqual(made.missingTargetIds, ["i3"]);
});

test("値段だけの表を上げても、説明・アレルギー・大きさは消えない", () => {
	const made = plan("品名,価格\n季節のサラダ,900\n新しい品,500\n", { existing: asExisting(ITEMS) });
	const [salad, added] = made.actions;
	assert.ok(salad.type === "update" && added.type === "create");
	assert.deepEqual(salad.patch, { priceAmount: 900 });
	// 新しい品の税の扱いは、店が答えるまで流せない
	assert.deepEqual([made.needsTaxAnswer, made.summary.isReady], [true, false]);
	const answered = menus("品名,価格\n新しい品,500\n", { priceIncludesTax: true });
	const ready = planMenuImport({ counts: answered.table.counts, map: answered.map, rows: answered.rows, existing: [] });
	assert.deepEqual([ready.needsTaxAnswer, ready.summary.isReady], [false, true]);
});

test("確かめ済みのアレルギーを、«未確認» の表で戻さない", () => {
	const unchecked = { ...ITEM, allergenStatus: "unchecked" as const, allergens: [], mayContain: [], priceAmount: 990 };
	const [action] = plan(csvOf([unchecked]), { existing: asExisting([ITEM]) }).actions;
	assert.ok(action.type === "update");
	assert.ok(!("allergens" in action.patch) && !("allergenStatus" in action.patch));
	assert.ok(action.kept.some(({ field }) => field === "allergens"));
});

test("自分の表をもう一度上げると、店の画面で直した値段は残る", () => {
	const csv = "区分,品名,価格,説明\n前菜,サラダ,880,旬の野菜\n前菜,スープ,500,\n";
	const made = plan(csv);
	const ids = Object.fromEntries(made.actions.map(({ rowNo }) => [rowNo, `m${rowNo}`]));
	const previous = toPreviousRows(made.actions, ids);
	const existing = previous.map(
		({ targetId, record }): ExistingMenuItem => ({
			...record,
			id: targetId,
			priceAmount: record.name === "サラダ" ? 950 : record.priceAmount,
		}),
	);
	const again = plan("区分,品名,価格,説明\n前菜,サラダ,900,旬の野菜 10 種\n前菜,スープ,550,\n", { existing, previous });
	const [salad, soup] = again.actions;
	assert.ok(salad.type === "update" && soup.type === "update");
	assert.deepEqual(salad.patch, { description: "旬の野菜 10 種" });
	assert.deepEqual(salad.kept, [{ field: "priceAmount", current: 950, incoming: 900 }]);
	assert.deepEqual(soup.patch, { priceAmount: 550 });
});

test("同じ名前で値段の違う品は 2 つとも残し、全く同じ行は 1 つにする", () => {
	const made = plan("区分,品名,価格\nワイン,見本の赤,800\nワイン,見本の赤,4500\nワイン,見本の赤,800\n");
	assert.deepEqual(
		made.actions.map(({ type }) => type),
		["create", "create", "into_row"],
	);
});
