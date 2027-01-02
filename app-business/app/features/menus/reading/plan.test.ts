import type { MenuItem, MenuSection, TaxToday } from "@shared/domain/menu";
import { menuSheet, toCsv } from "@shared/domain/import";
import { describe, expect, it } from "vitest";
import { DEMO_CATALOG } from "../demo";
import { confirmRow, editRow, type DraftRow } from "./draft";
import { placeRows, planReading, toItemEdits, toNewItems, type ReadingPlan } from "./plan";
import { openTable, rowsOfTable, rowsOfText } from "./sources";

const tax: TaxToday = { standard: 1000, food: 800 };
const sections: MenuSection[] = [
	{ ...DEMO_CATALOG.sections[0], id: "s1", name: "揚げ物" },
	{ ...DEMO_CATALOG.sections[0], id: "s2", name: "ランチ" },
];
const dish = (part: Partial<MenuItem>): MenuItem => ({
	...DEMO_CATALOG.items[0],
	id: "karaage",
	sectionId: "s1",
	name: "鶏の唐揚げ",
	description: null,
	priceAmount: 680,
	lunchPriceAmount: null,
	takeoutPriceAmount: null,
	deliveryPriceAmount: null,
	priceIncludesTax: true,
	priceNote: null,
	isAlcohol: false,
	allergenStatus: "unchecked",
	allergens: [],
	mayContain: [],
	labels: [],
	isSignature: false,
	servingSlots: [],
	translations: {},
	options: [],
	isPublished: true,
	...part,
});
const catalog = (...items: MenuItem[]) => ({ sections, items });
const text = (content: string, page = 0) => rowsOfText(content, { page, tax, known: [] });
const table = (content: string) => {
	const opened = openTable(content);
	if (!opened.ok) throw new Error(opened.reason);
	return rowsOfTable(opened.opened.table, opened.opened.columns, { page: 0, tax, known: [] }).rows;
};
const kinds = (rows: readonly DraftRow[], plan: ReadingPlan) => rows.map(({ id }) => plan.rows.get(id)!.kind);
const choose = (row: DraftRow, choice: DraftRow["choice"]): DraftRow => ({ ...confirmRow(row), choice });
const setOf = (plan: ReadingPlan) => toItemEdits(plan.updates, new Map(sections.map(({ id, name }) => [name, id])));

describe("登録済みの料理と価格だけが違う行", () => {
	const both = dish({ lunchPriceAmount: 580 });
	const rows = text("鶏の唐揚げ 780\nポテトサラダ 460");

	it("扱いを選択するまで登録しない。ほかの行は登録できる", () => {
		const plan = planReading(rows, catalog(both));
		expect(kinds(rows, plan)).toEqual(["held", "create"]);
		expect(plan.creates.map(({ record }) => record.name)).toEqual(["ポテトサラダ"]);
		expect(plan.rows.get(rows[0].id)!.check).toMatchObject({
			reason: "price_differs",
			choices: ["update", "lunch", "new", "skip"],
			value: null,
			isRegistered: true,
			current: { priceAmount: 680, lunchPriceAmount: 580 },
			incoming: { priceAmount: 780 },
		});
	});
	it("«価格を更新する» は、書かれていないランチの価格を変えない", () => {
		const [set] = setOf(planReading([choose(rows[0], "update")], catalog(both)));
		expect(set.set).toEqual({ priceAmount: 780, lunchPriceAmount: 580 });
	});
	it("«ランチの価格として加える» は、ディナーの価格を変えない", () => {
		const plan = planReading([choose(rows[0], "lunch")], catalog(dish({})));
		expect(setOf(plan)[0].set).toEqual({ priceAmount: 680, lunchPriceAmount: 780 });
		// ディナーのみの料理では、ランチにも提供する
		const dinner = planReading([choose(rows[0], "lunch")], catalog(dish({ servingSlots: ["dinner"] })));
		expect(setOf(dinner)[0].set).toEqual({
			priceAmount: 680,
			lunchPriceAmount: 780,
			servingSlots: ["lunch", "dinner"],
		});
	});
	it("«別の料理として登録する» は追加、«登録しない» は何もしない。どちらの後も、選択を変更できる", () => {
		const added = planReading([choose(rows[0], "new")], catalog(both));
		expect(added.counts).toMatchObject({ create: 1, update: 0 });
		expect(added.rows.get(rows[0].id)!.check).toMatchObject({ reason: "price_differs", value: "new" });
		const skipped = planReading([choose(rows[0], "skip")], catalog(both));
		expect(skipped.counts).toMatchObject({ create: 0, update: 0, skipped: 1 });
		expect(skipped.rows.get(rows[0].id)!.check).toMatchObject({ value: "skip" });
	});
	it("ランチのみの料理には «ランチの価格として加える» を示さない", () => {
		const plan = planReading(rows.slice(0, 1), catalog(dish({ servingSlots: ["lunch"] })));
		expect(plan.rows.get(rows[0].id)!.check!.choices).toEqual(["update", "new", "skip"]);
		const updated = planReading([choose(rows[0], "update")], catalog(dish({ servingSlots: ["lunch"] })));
		expect(setOf(updated)[0].set).toEqual({ priceAmount: 780, lunchPriceAmount: null });
	});
	it("ランチの行では、料理の価格の更新と、ランチの価格の追加を区別する", () => {
		const [row] = text("鶏の唐揚げ 580").map((one) => editRow(one, { servingSlots: ["lunch"] }));
		expect(planReading([row], catalog(dish({}))).rows.get(row.id)!.check!.choices).toEqual([
			"lunch",
			"update",
			"new",
			"skip",
		]);
		const setBy = (choice: DraftRow["choice"], item: MenuItem) =>
			setOf(planReading([choose(row, choice)], catalog(item)))[0].set;
		expect(setBy("update", dish({}))).toEqual({ priceAmount: 580, lunchPriceAmount: null });
		expect(setBy("lunch", dish({}))).toEqual({ priceAmount: 680, lunchPriceAmount: 580 });
		// ランチの価格を登録済みの料理では、どちらも同じ結果になるため、選択肢を 1 つにする
		const priced = dish({ lunchPriceAmount: 500 });
		expect(planReading([row], catalog(priced)).rows.get(row.id)!.check!.choices).toEqual(["update", "new", "skip"]);
		expect(setBy("update", priced)).toEqual({ priceAmount: 680, lunchPriceAmount: 580 });
	});
	it("税の区分だけが違う場合も、価格が違うものとして確認を求める。書かれていない場合は、登録している区分で比べる", () => {
		const untaxed = catalog(dish({ priceIncludesTax: false }));
		const same = text("鶏の唐揚げ 680");
		expect(kinds(same, planReading(same, untaxed))).toEqual(["same"]);
		const stated = same.map((row) => ({ ...row, isTaxStated: true }));
		expect(kinds(stated, planReading(stated, untaxed))).toEqual(["held"]);
	});
});

describe("料理名と説明が同じで、価格だけが違う行", () => {
	const rows = text("鮭の塩焼き 780\n豚の角煮 880\n鮭の塩焼き 980\n豚の角煮 1080");

	it("同じ料理か別の料理かを区別できないため、扱いを選択するまで登録しない", () => {
		const plan = planReading(rows, catalog());
		expect(kinds(rows, plan)).toEqual(["create", "create", "held", "held"]);
		expect(plan.creates.map(({ record }) => record.priceAmount)).toEqual([780, 880]);
		expect(plan.rows.get(rows[2].id)!.check).toMatchObject({
			reason: "same_name",
			choices: ["new", "skip"],
			value: null,
		});
		expect(placeRows(rows, catalog()).map(({ place }) => place)).toEqual(["ready", "ready", "check", "check"]);
	});
	it("扱いを選択した行だけを登録する", () => {
		const chosen = [rows[0], rows[1], choose(rows[2], "new"), choose(rows[3], "skip")];
		const plan = planReading(chosen, catalog());
		expect(kinds(chosen, plan)).toEqual(["create", "create", "create", "skipped"]);
		expect(plan.creates.map(({ record }) => record.priceAmount)).toEqual([780, 880, 980]);
	});
	it("選択していない行と同じ内容の行も、登録しないまま残す。一方を登録すると、もう一方はその行にまとめる", () => {
		const three = text("鮭の塩焼き 780\n鮭の塩焼き 980\n鮭の塩焼き 980");
		expect(kinds(three, planReading(three, catalog()))).toEqual(["create", "held", "held"]);
		const chosen = [three[0], choose(three[1], "new"), three[2]];
		expect(kinds(chosen, planReading(chosen, catalog()))).toEqual(["create", "create", "joined"]);
	});
	it("時間帯を選択すると、1 品にまとめる", () => {
		const slotted = [
			editRow(rows[0], { servingSlots: ["lunch"] }),
			rows[1],
			editRow(rows[2], { servingSlots: ["dinner"] }),
		];
		const plan = planReading(slotted, catalog());
		expect(kinds(slotted, plan)).toEqual(["create", "create", "joined"]);
		expect(plan.creates[0].record).toMatchObject({ lunchPriceAmount: 780, priceAmount: 980 });
	});
});

describe("«価格を更新する» で変わる価格", () => {
	const checkOf = (slots: MenuItem["servingSlots"], item: Partial<MenuItem>) => {
		const [row] = text("鶏の唐揚げ 480").map((one) => (slots.length ? editRow(one, { servingSlots: slots }) : one));
		const { choices, updates } = planReading([row], catalog(dish(item))).rows.get(row.id)!.check!;
		const [set] = setOf(planReading([choose(row, "update")], catalog(dish(item)))).map((edit) => edit.set);
		return { first: choices[0], updates, prices: [set.lunchPriceAmount, set.priceAmount] };
	};
	it("ランチの行の価格で、ディナーの価格も変わる場合は、ランチの価格として加える選択肢を先に示す", () => {
		expect(checkOf(["lunch"], {})).toEqual({ first: "lunch", updates: "both", prices: [null, 480] });
	});
	it("一方の時間帯の価格だけが変わる場合は、その時間帯を示す", () => {
		const both = { lunchPriceAmount: 580 };
		expect(checkOf(["lunch"], both)).toEqual({ first: "update", updates: "lunch", prices: [480, 680] });
		expect(checkOf(["dinner"], both)).toEqual({ first: "update", updates: "dinner", prices: [580, 480] });
		expect(checkOf(["dinner"], {})).toEqual({ first: "update", updates: "dinner", prices: [680, 480] });
		expect(checkOf([], both)).toEqual({ first: "update", updates: "dinner", prices: [580, 480] });
	});
	it("料理の価格が 1 つの場合は、時間帯を示さない", () => {
		expect(checkOf([], {})).toEqual({ first: "update", updates: "all", prices: [null, 480] });
		expect(checkOf(["lunch"], { servingSlots: ["lunch"] })).toEqual({
			first: "update",
			updates: "all",
			prices: [null, 480],
		});
	});
});

describe("ディナーのみの料理をランチにも提供する行", () => {
	const left = dish({ servingSlots: ["dinner"], lunchPriceAmount: 580 });
	const withoutColumn = "商品番号,料理名,価格,提供の時間帯\nkaraage,鶏の唐揚げ,680,";
	const withColumn = "商品番号,料理名,価格,ランチの価格,提供の時間帯\nkaraage,鶏の唐揚げ,680,580,";
	const answer = (row: DraftRow, lunch: "keep" | "drop"): DraftRow => ({ ...row, answers: { lunch } });

	it.each([
		["無い", withoutColumn],
		["ある", withColumn],
	])("以前に登録したランチの価格が残る場合は、選択するまで更新しない（ランチの価格の列が%s表）", (_, content) => {
		const rows = table(content);
		const plan = planReading(rows, catalog(left));
		expect(kinds(rows, plan)).toEqual(["held"]);
		expect(plan.updates).toHaveLength(0);
		expect(plan.rows.get(rows[0].id)).toMatchObject({
			followUps: [{ kind: "lunch", lunch: 580, price: 680, isBoth: true, value: null }],
		});
		expect(placeRows(rows, catalog(left))[0].place).toBe("check");
		const setBy = (lunch: "keep" | "drop") => setOf(planReading([answer(rows[0], lunch)], catalog(left)))[0].set;
		expect(setBy("keep")).toEqual({ servingSlots: [] });
		expect(setBy("drop")).toEqual({ servingSlots: [], priceAmount: 680, lunchPriceAmount: null });
	});
	it("残るランチの価格を、行に示す", () => {
		const [row] = table(withoutColumn);
		expect(planReading([row], catalog(left)).rows.get(row.id)!.keptLunch).toBe(580);
	});
	it("表でランチの価格を変更・削除した場合と、ランチの価格が残っていない場合は、確認を求めない", () => {
		const setBy = (content: string, item: MenuItem) => setOf(planReading(table(content), catalog(item)))[0].set;
		expect(setBy(withColumn.replace("580", "600"), left)).toMatchObject({ lunchPriceAmount: 600 });
		expect(setBy(withColumn.replace("580", ""), left)).toMatchObject({ lunchPriceAmount: null });
		expect(setBy(withoutColumn, { ...left, lunchPriceAmount: null })).toEqual({ servingSlots: [] });
	});
	it("商品番号の無い表では、画面に示していない価格を使わない", () => {
		const rows = table("料理名,価格,提供の時間帯\n鶏の唐揚げ,780,");
		expect(planReading(rows, catalog(left)).rows.get(rows[0].id)!.check!.incoming.lunchPriceAmount).toBeNull();
		expect(setOf(planReading([choose(rows[0], "update")], catalog(left)))[0].set).toEqual({
			priceAmount: 780,
			lunchPriceAmount: null,
			servingSlots: [],
		});
	});
});

describe("同じ名前のサイズを、ランチとディナーに分けて登録した料理", () => {
	const size = (priceDelta: number, servingSlot: "lunch" | "dinner" | null, name = "大盛り") => ({
		kind: "size" as const,
		name,
		priceDelta,
		servingSlot,
	});
	const sized = dish({
		priceAmount: 580,
		options: [size(100, "lunch"), size(200, "dinner"), size(-50, null, "小盛り")],
	});
	const sheet = (price: number, sizes: string) =>
		`商品番号,料理名,価格,サイズ別の価格\nkaraage,鶏の唐揚げ,${price},"${sizes}"`;

	it("サイズの価格だけを変更しても、それぞれの時間帯を引き継ぐ", () => {
		const rows = table(sheet(580, "大盛り 700円 / 大盛り 800円 / 小盛り 530円"));
		expect(setOf(planReading(rows, catalog(sized)))[0].set.options).toEqual([
			size(120, "lunch"),
			size(220, "dinner"),
			size(-50, null, "小盛り"),
		]);
	});
	it("件数が変わり、どの時間帯のサイズかを決められない行は、確認するまで登録せず、サイズを変更しない", () => {
		const rows = table(sheet(600, "大盛り 700円 / 小盛り 550円"));
		const plan = planReading(rows, catalog(sized));
		expect(kinds(rows, plan)).toEqual(["held"]);
		expect(plan.rows.get(rows[0].id)!.followUps).toEqual([{ kind: "sizes", value: null }]);
		const [{ set }] = setOf(planReading([{ ...rows[0], answers: { sizes: "keep" } }], catalog(sized)));
		expect(set).toEqual({ priceAmount: 600, lunchPriceAmount: null });
	});
});

describe("ランチとディナーのメニュー表にある同じ料理", () => {
	const lunch = text("【ランチ】\n鶏の唐揚げ 580", 0).map((row) => editRow(row, { servingSlots: ["lunch"] }));
	const dinner = text("【揚げ物】\n鶏の唐揚げ 680", 1).map((row) => editRow(row, { servingSlots: ["dinner"] }));

	it("1 品にまとめ、両方の価格を登録する。見出しが違う場合は、ディナーの見出しにすることを示す", () => {
		const rows = [...lunch, ...dinner];
		const plan = planReading(rows, catalog());
		expect(kinds(rows, plan)).toEqual(["create", "joined"]);
		expect(plan.creates[0].record).toMatchObject({
			sectionName: "揚げ物",
			priceAmount: 680,
			lunchPriceAmount: 580,
			servingSlots: ["lunch", "dinner"],
		});
		expect(plan.rows.get(rows[1].id)).toMatchObject({
			check: { reason: "section_differs", value: "join", isHeld: false },
			target: "鶏の唐揚げ",
			prices: { priceAmount: 680, lunchPriceAmount: 580 },
		});
	});
	it("見出しが同じ場合も、まとめることを示し、別の料理として登録できる", () => {
		const rows = [...lunch, ...dinner].map((row) => ({ ...row, section: "揚げ物" }));
		expect(planReading(rows, catalog()).rows.get(rows[1].id)!.check).toMatchObject({
			reason: "joined",
			choices: ["join", "new"],
			value: "join",
		});
		const apart = planReading([rows[0], choose(rows[1], "new")], catalog());
		expect(apart.creates.map(({ record }) => [record.priceAmount, record.servingSlots])).toEqual([
			[580, ["lunch"]],
			[680, ["dinner"]],
		]);
		expect(apart.rows.get(rows[1].id)!.check).toMatchObject({ reason: "joined", value: "new" });
	});
	it("確認が残っている行は、まとめる対象から除く。確認した行だけを登録する", () => {
		const rows: DraftRow[] = [{ ...lunch[0], issues: ["price_unsure"] }, dinner[0]];
		const plan = planReading(rows, catalog());
		expect(kinds(rows, plan)).toEqual(["held", "create"]);
		expect(plan.creates[0].record).toMatchObject({ priceAmount: 680, servingSlots: ["dinner"] });
	});
	it("登録済みのディナーのみの料理に、ランチの行をまとめる", () => {
		const plan = planReading(lunch, catalog(dish({ servingSlots: ["dinner"] })));
		expect(kinds(lunch, plan)).toEqual(["update"]);
		expect(setOf(plan)[0].set).toMatchObject({ lunchPriceAmount: 580, priceAmount: 680 });
	});
	it("まとめた行で確定した料理の種類を、登録する料理に使う", () => {
		const rows = [lunch[0], { ...dinner[0], category: { id: "Q1", name: "唐揚げ" } }];
		const [item] = toNewItems(planReading(rows, catalog()).creates, new Map(), true);
		expect(item).toMatchObject({ id: lunch[0].id, dishCategoryId: "Q1", isPublished: true });
	});
});

describe("読み取り元に無い項目", () => {
	it("説明・時間帯・酒類・価格の表記が書かれていなくても、登録済みの値を変えない", () => {
		const full = dish({
			description: "にんにく醤油に一晩漬けています",
			servingSlots: ["dinner"],
			isAlcohol: true,
			priceNote: "5個",
			options: [{ kind: "size", name: "大", priceDelta: 200, servingSlot: null }],
		});
		const rows = text("鶏の唐揚げ 680");
		expect(kinds(rows, planReading(rows, catalog(full)))).toEqual(["same"]);
		expect(setOf(planReading([choose(text("鶏の唐揚げ 780")[0], "update")], catalog(full)))[0].set).toEqual({
			priceAmount: 780,
			lunchPriceAmount: null,
		});
	});
	it("価格を読み取れなかった行は、登録済みの価格を削除しない", () => {
		const rows = text("鶏の唐揚げ").map(confirmRow);
		expect(kinds(rows, planReading(rows, catalog(dish({}))))).toEqual(["same"]);
	});
	it("説明が違う同じ名前の料理は、別の料理として登録することを示す", () => {
		const rows = table("料理名,価格,説明\n鶏の唐揚げ,680,塩味");
		const plan = planReading(rows, catalog(dish({ description: "醤油味" })));
		expect(kinds(rows, plan)).toEqual(["create"]);
		expect(plan.rows.get(rows[0].id)!.check).toMatchObject({ reason: "same_name", value: "new", isHeld: false });
	});
});

describe("出力した表を編集して登録し直す", () => {
	const items = [
		dish({
			description: "醤油味",
			lunchPriceAmount: 580,
			options: [
				{ kind: "size", name: "大", priceDelta: 200, servingSlot: "dinner" },
				{ kind: "addition", name: "レモン", priceDelta: 50, servingSlot: null },
			],
			translations: { en: { name: "Fried chicken", description: "Soy sauce" }, ko: { name: "닭튀김" } },
			allergenStatus: "listed",
			allergens: ["wheat"] as MenuItem["allergens"],
			labels: ["popular"],
			isSignature: true,
		}),
		dish({
			id: "draft",
			sectionId: null,
			name: "季節の混ぜご飯",
			priceAmount: null,
			priceNote: "時価",
			isPublished: false,
			dishCategory: null,
		}),
	];
	const names = new Map(sections.map(({ id, name }) => [id, name]));
	const { headers, rows: cells } = menuSheet(
		items.map((item) => ({
			...item,
			sectionName: names.get(item.sectionId ?? "") ?? null,
			nameEn: item.translations.en?.name ?? null,
			descriptionEn: item.translations.en?.description ?? null,
			sizes: item.options.filter(({ kind }) => kind === "size"),
		})),
	);
	const csv = toCsv(headers, cells);
	it("変更していない表は、すべて変更なしになる", () => {
		const rows = placeRows(table(csv), catalog(...items));
		expect(kinds(rows, planReading(rows, catalog(...items)))).toEqual(["same", "same"]);
		expect(rows.map(({ place }) => place)).toEqual(["same", "same"]);
	});
	it("料理名と価格の変更を、同じ料理の更新として扱い、変えた項目だけを送信する", () => {
		const edited = csv.replace("鶏の唐揚げ", "若鶏の唐揚げ").replace("680", "700");
		const plan = planReading(table(edited), catalog(...items));
		expect(plan.counts).toMatchObject({ create: 0, update: 1, same: 1 });
		expect(setOf(plan)[0].set).toMatchObject({ name: "若鶏の唐揚げ", priceAmount: 700, lunchPriceAmount: 580 });
		expect(setOf(plan)[0].set).not.toHaveProperty("description");
	});
	it("英語名とサイズを変更しても、ほかの言語・追加・サイズの時間帯を失わない", () => {
		const edited = csv.replace("Fried chicken", "Karaage").replace("大 880円", "大 900円");
		const [{ set }] = setOf(planReading(table(edited), catalog(...items)));
		expect(set.translations).toEqual({
			en: { name: "Karaage", description: "Soy sauce" },
			ko: { name: "닭튀김" },
		});
		expect(set.options).toEqual([
			{ kind: "size", name: "大", priceDelta: 220, servingSlot: "dinner" },
			{ kind: "addition", name: "レモン", priceDelta: 50, servingSlot: null },
		]);
	});
	it("料理の種類が未確定の料理は、表で公開に変更しても公開しない", () => {
		const lines = csv.split("\r\n");
		const edited = lines.map((line) => (line.includes("季節の混ぜご飯") ? line.replace(/×$/, "○") : line)).join("\r\n");
		expect(edited).not.toBe(csv);
		expect(planReading(table(edited), catalog(...items)).counts).toMatchObject({ update: 0, same: 2 });
	});
});

describe("確認の画面での位置", () => {
	it("判断が必要な行、そのまま登録できる行、登録済みの内容と同じ行に分ける", () => {
		const rows = placeRows(text("鶏の唐揚げ 680\nポテトサラダ 460\nだし巻き卵 600\n本日の一品"), {
			sections,
			items: [dish({}), dish({ id: "egg", name: "だし巻き卵", priceAmount: 580 })],
		});
		expect(rows.map(({ place }) => place)).toEqual(["same", "ready", "check", "check"]);
	});
	it("入力の途中では位置を変えない", () => {
		const [row] = placeRows(text("鶏の唐揚げ 780"), catalog(dish({})));
		const edited = editRow(row, { price: 680 });
		expect(placeRows([edited], catalog(dish({})))[0].place).toBe("check");
		expect(placeRows([edited], catalog(dish({})), true)[0].place).toBe("same");
	});
	it("登録済みの内容と同じ行には、読み取りの内容の確認を求めない", () => {
		const rows = placeRows(table("見出し,料理名,価格\nドリンク,ハイボール,480"), {
			sections,
			items: [dish({ name: "ハイボール", priceAmount: 480, isAlcohol: true })],
		});
		expect(rows[0]).toMatchObject({ place: "same", notes: [] });
	});
});

describe("登録する料理", () => {
	it("見出しを ID に置き換え、税の区分と金額を読み取ったまま渡す", () => {
		const rows = text("【 揚げ物 】\n鶏の唐揚げ 2200\n枝豆 380").map((row, index) => ({
			...row,
			isTaxIncluded: false,
			section: index === 1 ? null : row.section,
		}));
		const items = toNewItems(planReading(rows, catalog()).creates, new Map([["揚げ物", "s1"]]), false);
		expect(items).toMatchObject([
			{ id: rows[0].id, sectionId: "s1", priceAmount: 2200, priceIncludesTax: false },
			{ id: rows[1].id, sectionId: null, priceAmount: 380 },
		]);
	});
	it("公開するのは、料理の種類を店舗が確定した料理だけ", () => {
		const [plain, decided] = text("つくね 220\nねぎま 190");
		const rows = [plain, { ...decided, category: { id: "Q1", name: "焼き鳥" } }];
		const published = (isPublishing: boolean) =>
			toNewItems(planReading(rows, catalog()).creates, new Map(), isPublishing).map((item) => [
				item.dishCategoryId,
				item.isPublished,
			]);
		expect(published(true)).toEqual([
			[null, false],
			["Q1", true],
		]);
		expect(published(false).map(([, isPublished]) => isPublished)).toEqual([false, false]);
	});
	it("アレルギーは、表で確認済みの場合だけ登録する", () => {
		const [item] = toNewItems(
			planReading(table("料理名,価格,アレルギー\n枝豆,380,小麦"), catalog()).creates,
			new Map(),
			false,
		);
		expect(item).toMatchObject({ allergenStatus: "unchecked", allergens: [], mayContain: [] });
	});
});
