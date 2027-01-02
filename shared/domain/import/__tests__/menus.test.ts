import assert from "node:assert/strict";
import test from "node:test";
import { menuSheet, toCsv, type MenuExportRow } from "../export";
import { convertMenus, type ImportedMenuItem, type MenuConvertOptions } from "../menus";
import { planMenuImport, type ExistingMenuItem, type MenuImportPlan, type MenuPlanInput } from "../planMenus";
import { toPreviousRows } from "../plan";
import { codes, cpuMs, open } from "./helpers";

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
	sectionName: "前菜",
	name: "季節のサラダ",
	nameEn: "Seasonal salad",
	description: "旬の野菜。\n毎日変わります",
	descriptionEn: null,
	priceAmount: 880,
	lunchPriceAmount: null,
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
	servingSlots: ["dinner"],
	isPublished: true,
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
		servingSlots: [],
		isPublished: false,
	},
	{
		...ITEM,
		id: "i3",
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

test("同じ名前のサイズを昼と夜に分けた料理: 件数が同じなら価格を変え、件数が変わればサイズを変えずに知らせる", () => {
	const sizes = [
		{ name: "大盛り", priceDelta: 100 },
		{ name: "大盛り", priceDelta: 200 },
	];
	const [item] = asExisting([{ ...ITEM, sizes }]);
	const existing = [{ ...item, sizeSlots: ["lunch" as const, "dinner" as const] }];
	const edit = (next: typeof sizes) => plan(csvOf([{ ...ITEM, sizes: next }]), { existing }).actions[0];
	const [lunch, dinner] = sizes;
	const changed = edit([{ ...lunch, priceDelta: 120 }, dinner]);
	assert.deepEqual(changed.type === "update" && changed.patch, { sizes: [{ ...lunch, priceDelta: 120 }, dinner] });
	const unclear = edit([{ ...lunch, priceDelta: 120 }]);
	assert.equal(unclear.type, "unchanged");
	assert.deepEqual(unclear.type === "unchanged" && unclear.kept.map(({ field }) => field), ["sizes"]);
});

test("値段だけの表を上げても、説明・アレルギー・大きさは消えない", () => {
	const csv = "品名,価格\n季節のサラダ,900\n新しい品,500\n";
	const [held] = plan(csv, { existing: asExisting(ITEMS) }).actions;
	assert.deepEqual(held, { type: "skip", rowNo: 2, reason: "needs_choice" }, "価格の変更は、店舗が選ぶまで登録しない");
	const made = plan(csv, { existing: asExisting(ITEMS), choices: { 2: "update" } });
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
	const next = "区分,品名,価格,説明\n前菜,サラダ,900,旬の野菜 10 種\n前菜,スープ,550,\n";
	assert.deepEqual(
		plan(next, { existing, previous }).actions.map(({ type }) => type),
		["update", "skip"],
		"前回から価格を変えた行は、店舗が選ぶまで登録しない",
	);
	const again = plan(next, { existing, previous, choices: { 3: "update" } });
	const [salad, soup] = again.actions;
	assert.ok(salad.type === "update" && soup.type === "update");
	assert.deepEqual(salad.patch, { description: "旬の野菜 10 種" });
	assert.deepEqual(salad.kept, [{ field: "priceAmount", current: 950, incoming: 900 }]);
	assert.deepEqual(soup.patch, { priceAmount: 550 });
});

test("同じ名前で値段の違う品は、別の料理かどうかを店舗が選ぶまで登録せず、全く同じ行は 1 つにする (#2397)", () => {
	const csv = "区分,品名,価格\nワイン,見本の赤,800\nワイン,見本の赤,4500\nワイン,見本の赤,800\n";
	const asked = plan(csv);
	assert.deepEqual(typesOf(asked), ["create", "skip", "into_row"]);
	assert.deepEqual(
		asked.checks.map(({ rowNo, reason, isHeld, choices }) => [rowNo, reason, isHeld, choices]),
		[[3, "same_name", true, ["new", "skip"]]],
	);
	assert.deepEqual([asked.summary.skippedBy, asked.summary.isReady], [{ needs_choice: 1 }, false]);
	assert.deepEqual(typesOf(plan(csv, { choices: { 3: "new" } })), ["create", "create", "into_row"]);
	assert.deepEqual(plan(csv, { choices: { 3: "skip" } }).summary.skippedBy, { by_store: 1 });
});

test("昼の値段が 2 つある品は、どちらの値段かを店舗が選ぶまで、夜の行もまとめない (#2397)", () => {
	const head = "品名,時間帯,価格\n";
	for (const [csv, lunch] of [
		["見本の定食,ランチ,500\n見本の定食,ランチ,600\n見本の定食,ディナー,800\n", 3],
		["見本の定食,ランチ,500\n見本の定食,ディナー,800\n見本の定食,ランチ,600\n", 4],
	] as const) {
		const asked = plan(head + csv);
		assert.deepEqual(typesOf(asked), ["create", "skip", "skip"]);
		assert.deepEqual(
			asked.checks.map(({ rowNo, isHeld }) => [rowNo, isHeld]),
			[
				[3, true],
				[4, true],
			],
		);
		// 一方の昼の値段を選ぶと、夜の行をまとめる
		const settled = plan(head + csv, { choices: { [lunch]: "skip" } });
		const [created] = settled.actions;
		assert.ok(created.type === "create");
		assert.deepEqual([created.record.lunchPriceAmount, created.record.priceAmount], [500, 800]);
		assert.deepEqual(settled.checks, []);
	}
});

test("説明の違う同名の料理が先にあっても、価格だけが違う行は、店舗が選ぶまで登録しない (#2397)", () => {
	const asked = plan("品名,説明,価格\n見本の赤,グラス,800\n見本の赤,ボトル,4500\n見本の赤,ボトル,5500\n");
	assert.deepEqual(typesOf(asked), ["create", "create", "skip"]);
	assert.deepEqual(
		asked.checks.map(({ rowNo, isHeld }) => [rowNo, isHeld]),
		[
			[3, false],
			[4, true],
		],
	);
});

test("税: 店内と扱いの違う持ち帰り・配達の値段は、入れずに知らせる", () => {
	const read = (csv: string, options?: MenuConvertOptions) => {
		const [row] = menus(csv, options).rows;
		return [row.record?.priceAmount, row.record?.takeoutPriceAmount, codes(row, "check").includes("price_tax_differs")];
	};
	assert.deepEqual(read("品名,店内価格（税込）,テイクアウト価格（税抜）\nからあげ弁当,880,800\n"), [880, null, true]);
	assert.deepEqual(read("品名,価格（税込）,テイクアウト価格\nからあげ弁当,880,800円（税抜）\n"), [880, null, true]);
	assert.deepEqual(read("品名,価格（税込）,テイクアウト価格（税込）\nからあげ弁当,880,860\n"), [880, 860, false]);
	assert.deepEqual(read("品名,価格（税込）,テイクアウト価格\nからあげ弁当,880,860\n"), [880, 860, false]);
	// 店内の扱いが書いていなければ、店の答えを受けてから比べる
	const unknown = "品名,価格,テイクアウト価格（税抜）\nからあげ弁当,880,800\n";
	assert.deepEqual(read(unknown), [880, null, true]);
	assert.deepEqual(read(unknown, { priceIncludesTax: false }), [880, 800, false]);
	// 持ち帰りの値段だけの表を、税込の品へ入れない
	const existing = asExisting([ITEM]);
	const [held] = plan("品名,テイクアウト価格（税抜）\n季節のサラダ,700\n", { existing }).actions;
	assert.ok(held.type === "unchanged");
	assert.deepEqual(held.kept, [{ field: "takeoutPriceAmount", current: 860, incoming: 700 }]);
	const [same] = plan("品名,テイクアウト価格（税込）\n季節のサラダ,700\n", { existing }).actions;
	assert.ok(same.type === "update");
	assert.deepEqual(same.patch, { takeoutPriceAmount: 700 });
});

test("酒: 名前から分かるものは酒に、飲み物の区分で決められないものは «確かめてください» にする", () => {
	const read = (section: string, name: string) => {
		const [row] = menus(`区分,品名,価格\n${section},${name},500\n`).rows;
		return [row.record?.isAlcohol, codes(row, "check").find((code) => code.startsWith("alcohol")) ?? null];
	};
	for (const name of [
		"ウーロンハイ",
		"緑茶ハイ",
		"紹興酒",
		"ジントニック",
		"カシスオレンジ",
		"マッコリ",
		"緑茶割り",
		"見本の純米吟醸",
		"生中",
		"モスコミュール",
		"テキーラ",
		"ハイボール",
	])
		assert.deepEqual(read("ドリンク", name), [true, "alcohol_guessed"], name);
	for (const name of ["烏龍茶", "オレンジジュース", "コーラ", "ノンアルコールビール", "甘酒", "コーヒー"])
		assert.deepEqual(read("ドリンク", name), [false, null], name);
	assert.deepEqual(read("ドリンク", "見本スペシャル"), [false, "alcohol_unclear"]);
	for (const name of [
		"日本酒のゼリー",
		"ラムの香草焼き",
		"ジンジャーエール煮",
		"タルタルソース",
		"紹興酒漬けの海老",
		"ハイカラうどん",
	])
		assert.deepEqual(read("料理", name), [false, null], name);
	const written = (cell: string) => {
		const [row] = menus(`品名,価格,酒類\n見本ハイ,500,${cell}\n`).rows;
		return row.record?.isAlcohol;
	};
	assert.deepEqual(
		[written("○"), written("×"), written("酒類"), written("ソフトドリンク")],
		[true, false, true, false],
	);
});

test("書き出しの往復: 区切りの入った印・大きさ、酒でない «〜ハイ»、見出しの無い料理が、そのまま戻る", () => {
	const items: MenuExportRow[] = [
		ITEM,
		{
			...ITEM,
			id: "i9",
			sectionName: null,
			name: "見本ハイ",
			isAlcohol: false,
			labels: ["旬/野菜", "法人/VIP", "なし", "「特」"],
			sizes: [
				{ name: "並", priceDelta: 0 },
				{ name: "小/少なめ", priceDelta: -100 },
			],
		},
	];
	const { rows } = menus(csvOf(items));
	const back = rows[1].record as ImportedMenuItem;
	assert.deepEqual([back.sectionName, back.isAlcohol], [null, false]);
	assert.deepEqual([back.labels, back.sizes], [items[1].labels, items[1].sizes]);
	assert.deepEqual(codes(rows[1], "check"), []);
	assert.deepEqual(
		plan(csvOf(items), { existing: asExisting(items) }).actions.map(({ type }) => type),
		["unchanged", "unchanged"],
	);
});

test("上げ直し: 読めなくなった値段の欄で、いまの値段を消さない。空にした欄は消す", () => {
	const existing = asExisting([ITEM]);
	const [broken] = plan("品名,テイクアウト価格\n季節のサラダ,あとで\n", { existing }).actions;
	assert.equal(broken.type, "unchanged");
	const [cleared] = plan("品名,テイクアウト価格\n季節のサラダ,\n", { existing }).actions;
	assert.ok(cleared.type === "update");
	assert.deepEqual(cleared.patch, { takeoutPriceAmount: null });
});

test("提供の時間帯: «ランチ» «ディナー» に分けた表を時間帯として読む。時間帯ではない名前は見出しにする", () => {
	const read = (csv: string) =>
		menus(csv).rows.map(({ record }) => record && [record.name, record.sectionName, record.servingSlots]);
	assert.deepEqual(read("メニュー,料理名,価格\nランチ,定食,1000\n,カレー,900\nディナー,お造り,1800\n"), [
		["定食", null, ["lunch"]],
		["カレー", null, ["lunch"]],
		["お造り", null, ["dinner"]],
	]);
	assert.deepEqual(read("メニュー,料理名,価格\nグランドメニュー,定食,1000\nドリンク,お茶,300\n"), [
		["定食", null, []],
		["お茶", "ドリンク", []],
	]);
	// «提供の時間帯» の列では、空欄を上の行と同じとは読まない
	assert.deepEqual(read("提供の時間帯,料理名,価格\n昼・夜,定食,1000\n,カレー,900\n"), [
		["定食", null, ["lunch", "dinner"]],
		["カレー", null, []],
	]);
	const [row] = menus("メニュー,見出し,料理名,価格\n宴会,鍋,見本の鍋,3000\n").rows;
	assert.deepEqual([row.record?.sectionName, row.record?.servingSlots], ["鍋", []]);
	assert.ok(codes(row, "check").includes("serving_slots_unknown"));
});

test("公開: 列に «公開» と書いた料理だけを公開とする。«非公開» の列では、空欄を公開とする", () => {
	const read = (csv: string) => menus(csv).rows.map(({ record }) => record?.isPublished);
	assert.deepEqual(read("料理名,価格\nサラダ,880\n"), [false]);
	assert.deepEqual(read("料理名,価格,公開\nサラダ,880,○\nスープ,500,\n丼,900,×\n"), [true, false, false]);
	assert.deepEqual(read("料理名,価格,非公開\nサラダ,880,○\nスープ,500,\n"), [false, true]);
});

// ---------------------------------------------------------------------------
// 昼と夜の価格（#2377）。番号は、設計の場面の番号
// ---------------------------------------------------------------------------

const HEAD = "見出し,品名,説明,提供の時間帯,価格";
const withHead = (...lines: string[]) => [HEAD, ...lines, ""].join("\n");
/** 登録済みの料理。書いていない項目は空 */
const registered = (id: string, values: Partial<ExistingMenuItem>): ExistingMenuItem => ({
	...asExisting([ITEM])[0],
	id,
	itemId: id,
	sectionName: null,
	nameEn: null,
	description: null,
	takeoutPriceAmount: null,
	allergenStatus: "unchecked",
	allergens: [],
	mayContain: [],
	labels: [],
	isSignature: false,
	servingSlots: ["lunch", "dinner"],
	sizes: [],
	...values,
});
const typesOf = ({ actions }: MenuImportPlan) => actions.map(({ type }) => type);
const checksOf = ({ checks }: MenuImportPlan) => checks.map(({ rowNo, reason, isHeld }) => [rowNo, reason, isHeld]);
/** 計画を実行した後の料理 */
function run(existing: readonly ExistingMenuItem[], { actions }: MenuImportPlan): ExistingMenuItem[] {
	const patches = new Map(
		actions.flatMap((one) => (one.type === "update" ? [[one.targetId, one.patch] as const] : [])),
	);
	return [
		...existing.map((item) => ({ ...item, ...patches.get(item.id) })),
		...actions.flatMap((one) => (one.type === "create" ? [{ ...one.record, id: `new${one.rowNo}` }] : [])),
	];
}
const pricesOf = ({ priceAmount, lunchPriceAmount }: ImportedMenuItem) => [lunchPriceAmount, priceAmount];

test("昼の価格の列を読む。夜の価格が無い料理の昼の価格は登録せず、確認の対象とする", () => {
	const { rows } = menus("品名,夜の価格（税込）,昼の価格\n唐揚げ,900,800\n冷奴,300,300\n刺身,時価,1200\n");
	assert.deepEqual(
		rows.map(({ record }) => record && pricesOf(record)),
		[
			[800, 900],
			[null, 300],
			[null, null],
		],
	);
	assert.deepEqual(
		rows.map((row) => codes(row, "check").includes("lunch_price_alone")),
		[false, false, true],
	);
	assert.deepEqual(
		menus("品名,価格,ランチ価格\n唐揚げ,900,800\n").rows.map(({ record }) => record && pricesOf(record)),
		[[800, 900]],
	);
});

test("書き出しの往復: 昼と夜の価格と、提供の時間帯が、そのまま戻る", () => {
	const items: MenuExportRow[] = [
		{ ...ITEM, servingSlots: ["lunch", "dinner"], lunchPriceAmount: 780 },
		{ ...ITEM, id: "i2", name: "昼だけの定食", servingSlots: ["lunch"], priceAmount: 700 },
	];
	const existing = asExisting(items);
	assert.deepEqual(typesOf(plan(csvOf(items), { existing })), ["unchanged", "unchanged"]);
	const edited = plan(csvOf([{ ...items[0], lunchPriceAmount: 820 }, items[1]]), { existing });
	assert.deepEqual(edited.actions[0].type === "update" && edited.actions[0].patch, { lunchPriceAmount: 820 });
});

test("昼と夜に分けた表: 昼と夜の行を、昼と夜の価格を持つ 1 件にまとめる", () => {
	const made = plan(withHead(",唐揚げ,,昼,800", ",唐揚げ,,夜,900", ",冷奴,,夜,300", ",冷奴,,昼,300"));
	assert.deepEqual(typesOf(made), ["create", "into_row", "create", "into_row"]);
	assert.deepEqual(
		run([], made).map((item) => [item.name, ...pricesOf(item), item.servingSlots]),
		[
			["唐揚げ", 800, 900, ["lunch", "dinner"]],
			["冷奴", null, 300, ["lunch", "dinner"]],
		],
	);
	assert.deepEqual(made.checks, []);
});

test("昼だけ価格の記載が無い行は、夜の行とまとめずに、別の料理として登録するかを確認する (番号 220)", () => {
	const csv = withHead(",刺身,,昼,", ",刺身,,夜,1200");
	assert.deepEqual(checksOf(plan(csv)), [[3, "same_name", true]]);
	assert.deepEqual(typesOf(plan(csv, { choices: { 3: "new" } })), ["create", "create"]);
});

test("値上げの後の再度の取り込みは、2 件にせず価格の確認とし、店舗が選んだ価格だけを変える (番号 227・228・229)", () => {
	const existing = [
		registered("udon", { name: "うどん", servingSlots: ["dinner"], priceAmount: 900 }),
		registered("karaage", { name: "唐揚げ", priceAmount: 800 }),
	];
	const csv = withHead(",うどん,,昼,700", ",唐揚げ,,昼・夜,880");
	assert.deepEqual(typesOf(plan(csv, { existing })), ["update", "skip"], "昼の提供が無い料理には、昼の価格を加える");
	const both = [registered("udon", { name: "うどん", priceAmount: 900 }), existing[1]];
	const asked = plan(csv, { existing: both });
	assert.deepEqual(checksOf(asked), [
		[2, "price_differs", true],
		[3, "price_differs", true],
	]);
	assert.deepEqual(
		asked.checks.map(({ choices }) => choices),
		[
			["update", "lunch", "new", "skip"],
			["update", "new", "skip"],
		],
	);
	assert.deepEqual(asked.missingTargetIds, [], "確認中の料理を、ファイルに無い料理として数えない");
	const chosen = plan(csv, { existing: both, choices: { 2: "lunch", 3: "update" } });
	assert.deepEqual([typesOf(chosen), chosen.checks], [["update", "update"], []]);
	assert.deepEqual(run(both, chosen).map(pricesOf), [
		[700, 900],
		[null, 880],
	]);
});

test("昼と夜で見出しが違う料理は、夜の見出しで 1 件にまとめて示し、店舗は 2 件に分けられる (番号 230・232)", () => {
	const csv = withHead("定食,唐揚げ,,昼,800", "一品,唐揚げ,,夜,900");
	const made = plan(csv);
	assert.deepEqual(checksOf(made), [[3, "section_differs", false]]);
	assert.deepEqual(
		run([], made).map((item) => [item.sectionName, ...pricesOf(item)]),
		[["一品", 800, 900]],
	);
	// 昼の行を先に登録してある場合も、同じ結果になる
	const lunchOnly = [
		registered("i1", { name: "唐揚げ", sectionName: "定食", servingSlots: ["lunch"], priceAmount: 800 }),
	];
	const added = plan(withHead("一品,唐揚げ,,夜,900"), { existing: lunchOnly });
	assert.deepEqual([typesOf(added), checksOf(added)], [["update"], [[2, "section_differs", false]]]);
	assert.deepEqual(
		run(lunchOnly, added).map((item) => [item.sectionName, ...pricesOf(item), item.servingSlots]),
		[["一品", 800, 900, ["lunch", "dinner"]]],
	);
	const split = plan(csv, { choices: { 3: "new" } });
	assert.deepEqual(
		run([], split).map((item) => [item.sectionName, item.servingSlots]),
		[
			["定食", ["lunch"]],
			["一品", ["dinner"]],
		],
	);
	assert.deepEqual(split.checks, []);
});

test("昼と夜の価格を同時に更新する: 行の順によらず同じ結果とし、同じ表の再度の取り込みでは変えない (番号 288・289・290)", () => {
	const existing = [registered("i1", { name: "唐揚げ", lunchPriceAmount: 800, priceAmount: 900 })];
	const rows = [",唐揚げ,,昼,900", ",唐揚げ,,夜,1000"];
	for (const lines of [rows, [...rows].reverse()]) {
		const made = plan(withHead(...lines), { existing, choices: { 2: "update", 3: "update" } });
		assert.deepEqual(typesOf(made), ["update", "into_row"]);
		const after = run(existing, made);
		assert.deepEqual(after.map(pricesOf), [[900, 1000]]);
		assert.deepEqual(typesOf(plan(withHead(...lines), { existing: after })), ["unchanged", "unchanged"]);
		// 控えには、2 行を反映した値を残す。価格を変えた次の表でも、店舗が画面で変えた値を区別できる
		const [lead] = made.actions;
		assert.ok(lead.type === "update");
		assert.deepEqual([pricesOf(lead.record), lead.before], [[900, 1000], { lunchPriceAmount: 800, priceAmount: 900 }]);
	}
});

test("昼も夜も同じ価格の料理の、夜だけを更新する: 昼の価格は変わらない (番号 291)", () => {
	const existing = [registered("i1", { name: "唐揚げ", priceAmount: 800 })];
	const made = plan(withHead(",唐揚げ,,夜,900"), { existing, choices: { 2: "update" } });
	assert.deepEqual(run(existing, made).map(pricesOf), [[800, 900]]);
});

test("昼だけ・夜だけの料理と、時間帯の列が無い表の更新: 表示する価格を変える (番号 293)", () => {
	const existing = [
		registered("i1", { name: "塩唐揚げ", servingSlots: ["lunch"], priceAmount: 700, lunchPriceAmount: 650 }),
		registered("i2", { name: "冷奴", servingSlots: ["dinner"], priceAmount: 300 }),
	];
	const both = plan(withHead(",塩唐揚げ,,昼,700", ",冷奴,,夜,350"), {
		existing,
		choices: { 2: "update", 3: "update" },
	});
	assert.deepEqual(run(existing, both).map(pricesOf), [
		[null, 700],
		[null, 350],
	]);
	const plain = plan("品名,価格\n塩唐揚げ,750\n冷奴,500\n", { existing, choices: { 2: "update", 3: "update" } });
	assert.deepEqual(run(existing, plain).map(pricesOf), [
		[null, 750],
		[null, 500],
	]);
});

test("同じ名前・同じ時間帯の 2 行の両方で更新を選んでも、対象を決められないため登録しない (番号 294)", () => {
	const existing = [registered("i1", { name: "とり天", priceAmount: 900 })];
	const csv = withHead(",とり天,,夜,950", ",とり天,,夜,1500");
	const made = plan(csv, { existing, choices: { 2: "update", 3: "update" } });
	assert.deepEqual(typesOf(made), ["skip", "skip"]);
	assert.deepEqual(checksOf(made), [
		[2, "ambiguous", true],
		[3, "ambiguous", true],
	]);
});

test("片方だけが時価になる行は、その行だけを確認の対象とし、ほかの行を登録する (番号 295・296・297・298)", () => {
	const existing = [
		registered("i1", { name: "刺身", lunchPriceAmount: 900, priceAmount: 1200 }),
		registered("i2", { name: "焼き魚", priceAmount: null, priceNote: "時価" }),
	];
	const csv = withHead(",枝豆,,夜,350", ",刺身,,夜,時価", ",冷奴,,夜,300", ",焼き魚,,昼,900");
	const made = plan(csv, { existing, choices: { 3: "update", 5: "update" } });
	assert.deepEqual(typesOf(made), ["create", "skip", "create", "skip"]);
	assert.deepEqual(checksOf(made), [
		[3, "one_slot_without_price", true],
		[5, "one_slot_without_price", true],
	]);
	assert.deepEqual([made.summary.skippedBy, made.summary.ask], [{ needs_choice: 2 }, 0]);
	// 画面で刺身を昼だけの料理に変えた後は、夜の行を別の料理として登録できる
	const lunchOnly = [{ ...existing[0], servingSlots: ["lunch" as const], priceAmount: 900, lunchPriceAmount: null }];
	const split = plan(withHead(",刺身,,夜,時価"), { existing: lunchOnly, choices: { 2: "new" } });
	assert.deepEqual(
		run(lunchOnly, split).map((item) => [item.servingSlots, item.priceAmount, item.priceNote]),
		[
			[["lunch"], 900, null],
			[["dinner"], null, "時価"],
		],
	);
});

test("説明が違う行は別の料理として登録し、説明の列が無い表では名前で同じ料理とみなす", () => {
	const existing = [registered("i1", { name: "刺身", description: "2 点盛り", priceAmount: 900 })];
	const made = plan(withHead(",刺身,5 点盛り,昼・夜,1500"), { existing });
	assert.deepEqual([typesOf(made), checksOf(made)], [["create"], [[2, "same_name", false]]]);
	assert.deepEqual(typesOf(plan("品名,価格\n刺身,900\n", { existing })), ["unchanged"]);
});

test("登録しないことを選んだ行と、全く同じ行も登録しない", () => {
	const existing = [registered("i1", { name: "唐揚げ", priceAmount: 800 })];
	const csv = "品名,価格\n唐揚げ,900\n唐揚げ,900\n";
	assert.deepEqual(plan(csv, { existing }).summary.skippedBy, { needs_choice: 2 });
	assert.deepEqual(plan(csv, { existing, choices: { 2: "skip" } }).summary.skippedBy, { by_store: 2 });
	assert.deepEqual(typesOf(plan(csv, { existing, choices: { 2: "update" } })), ["update", "into_row"]);
});

test("同じ料理を 2 つの見出しや昼と夜に分けて書いた表を、もう一度取り込んでも、何も変わらない", () => {
	const csv = [
		"見出し,品名,提供の時間帯,価格,ラベル,看板メニュー",
		"定食,唐揚げ,昼,800,,○",
		"一品,唐揚げ,夜,900,人気,",
		"前菜,冷奴,,300,,",
		"おつまみ,冷奴,,300,おすすめ,",
		"",
	].join("\n");
	const made = plan(csv);
	assert.deepEqual(typesOf(made), ["create", "into_row", "create", "into_row"]);
	const existing = run([], made).map((item) => ({ ...item, itemId: item.id }));
	assert.deepEqual(
		existing.map(({ sectionName, labels, isSignature }) => [sectionName, labels, isSignature]),
		[
			["一品", ["人気"], true],
			["前菜", [], false],
		],
	);
	const previous = toPreviousRows(made.actions, { 2: "new2", 4: "new4" });
	for (const again of [plan(csv, { existing, previous }), plan(csv, { existing })])
		assert.deepEqual(run(existing, again), existing);
});

test("同じ名前の行が多い表でも、処理時間は行の数に比例する", () => {
	const { table, map, rows } = menus(
		`品名,価格\n${Array.from({ length: 5_000 }, (_, index) => `唐揚げ,${index + 1}`).join("\n")}\n`,
	);
	const startedAt = cpuMs();
	const choices = Object.fromEntries(rows.map(({ rowNo }) => [rowNo, "new" as const]));
	const made = planMenuImport({ counts: table.counts, map, rows, existing: [], choices });
	assert.equal(made.summary.create, 5_000);
	assert.ok(cpuMs() - startedAt < 2_000);
});
