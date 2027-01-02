/**
 * #2378 読み取った料理を、登録済みの料理・ほかの行と比べ、追加・更新・変更なしを決める。
 *
 * 【設計】
 * - 判定は、ファイルの取り込みの API と同じ規則（shared/domain/import/planMenus.ts）を使う。入力の方法によって結果が異ならないように、
 *   追加・更新・変更なしの判定に、この画面だけの規則を作らない。この画面で加えるのは、登録する前に店舗の確認を求める条件だけとする。
 * - 判断が必要な行が残っていても、ほかの行は登録できる。残した行は登録せず、画面に残す。
 * - 読み取り元に無い項目は、登録済みの値を変えない。写真に説明が無いことは、説明を削除する意味ではない。
 * - 店舗が選択した後も、選択を変更できるように、選択する前の判定も持つ。
 */
import type { MenuCatalog, MenuItemChange, NewMenuItem } from "@shared/contracts/menus";
import {
	type ExistingMenuItem,
	type ImportedMenuItem,
	type ImportRow,
	MENU_COLUMNS,
	type MenuCheck,
	type MenuCheckReason,
	type MenuChoice,
	type MenuImportPlan,
	inheritSizeSlots,
	type PlanAction,
	planMenuImport,
} from "@shared/domain/import";
import { nameKey } from "@shared/domain/import/text";
import { MENU_LABELS, servedSlots, type MenuItem, type MenuLabel, type ServingSlot } from "@shared/domain/menu";
import { lunchCheckOf, lunchPriceOf, servesBoth } from "../serving";
import { isLunchOnly, isWaiting, lacksDinner, recordOf, type DraftRow, type RowPlace } from "./draft";

/** join: ランチとディナーの行を 1 品にまとめる（選択しない場合の扱い） */
export type RowChoice = MenuChoice | "join";
/** 比べて示す値 */
export type Compared = Pick<
	ImportedMenuItem,
	"sectionName" | "description" | "priceAmount" | "lunchPriceAmount" | "servingSlots" | "priceIncludesTax"
>;
export type RowCheck = {
	reason: MenuCheckReason | "joined";
	/** 選択するまで、この行を登録しない */
	isHeld: boolean;
	choices: readonly RowChoice[];
	value: RowChoice | null;
	incoming: Compared;
	current: Compared;
	/** 比べた料理が登録済みか。false は、読み取ったほかの行 */
	isRegistered: boolean;
	/**
	 * «価格を更新する» で変わる価格。both: ランチとディナーの両方が、ランチの行の価格になる / lunch・dinner: 一方だけが変わる /
	 * all: 読み取った価格のとおりに変わる
	 */
	updates: "all" | "both" | ServingSlot;
};
/**
 * 登録済みの料理を更新する前に、店舗の確認が必要な内容。確認するまで、この行を登録しない。
 * lunch: 更新するとランチにも提供し、以前に登録したランチの価格（lunch）をお客様に表示する。price はディナーの価格 /
 * sizes: 同じ名前のサイズの件数が変わり、どの時間帯のサイズかを決められないため、サイズを変更しない
 */
export type FollowUp =
	| { kind: "lunch"; lunch: number; price: number | null; isBoth: boolean; value: "keep" | "drop" | null }
	| { kind: "sizes"; value: "keep" | null };
/** 変更する項目。画面の文言（menuMessages）のキーで持つ */
export type ChangedField =
	| "section"
	| "name"
	| "description"
	| "price"
	| "priceTax"
	| "priceNote"
	| "takeoutPrice"
	| "deliveryPrice"
	| "alcohol"
	| "allergy"
	| "labels"
	| "signature"
	| "servingSlots"
	| "languages"
	| "options"
	| "publishSetting";
/**
 * held: 確認が終わるまで登録しない / create: 追加 / update: 登録済みの料理を更新 / same: 変更なし /
 * joined: ほかの行と 1 品にまとめる / skipped: 店舗が登録しないことを選択した
 */
export type RowKind = "held" | "create" | "update" | "same" | "joined" | "skipped";
export type RowPlan = {
	kind: RowKind;
	check: RowCheck | null;
	followUps: readonly FollowUp[];
	/** まとめる先、または更新する料理の名前 */
	target: string | null;
	/** 登録済みの料理の種類。登録済みの料理でない場合は undefined */
	category: string | null | undefined;
	/** ランチとディナーの行をまとめた、または価格を更新した後の価格 */
	prices: Pick<ImportedMenuItem, "priceAmount" | "lunchPriceAmount" | "servingSlots"> | null;
	/** 行に書かれておらず、登録済みの値のまま残るランチの価格。欄に示す */
	keptLunch: number | null;
	changed: readonly ChangedField[];
};
export type NewDish = { row: DraftRow; record: ImportedMenuItem };
export type DishUpdate = { item: MenuItem; patch: Partial<ImportedMenuItem> };
export type ReadingPlan = {
	rows: ReadonlyMap<string, RowPlan>;
	creates: readonly NewDish[];
	updates: readonly DishUpdate[];
	counts: Readonly<Record<RowKind, number>>;
};

type Catalog = Pick<MenuCatalog, "items" | "sections">;
type Action = PlanAction<ImportedMenuItem>;

const sizesOf = ({ options }: Pick<MenuItem, "options">) => options.filter(({ kind }) => kind === "size");
const existingOf = (item: MenuItem, sectionNames: ReadonlyMap<string, string>): ExistingMenuItem => ({
	id: item.id,
	itemId: item.id,
	sectionName: sectionNames.get(item.sectionId ?? "") ?? null,
	name: item.name,
	nameEn: item.translations.en?.name ?? null,
	description: item.description,
	descriptionEn: item.translations.en?.description ?? null,
	priceAmount: item.priceAmount,
	lunchPriceAmount: item.lunchPriceAmount,
	takeoutPriceAmount: item.takeoutPriceAmount,
	deliveryPriceAmount: item.deliveryPriceAmount,
	priceIncludesTax: item.priceIncludesTax,
	priceNote: item.priceNote,
	isAlcohol: item.isAlcohol,
	allergenStatus: item.allergenStatus,
	allergens: item.allergens,
	mayContain: item.mayContain,
	allergenCandidates: [],
	labels: item.labels,
	isSignature: item.isSignature,
	servingSlots: item.servingSlots,
	isPublished: item.isPublished,
	sizes: sizesOf(item).map(({ name, priceDelta }) => ({ name, priceDelta })),
	sizeSlots: sizesOf(item).map(({ servingSlot }) => servingSlot),
	sortOrder: 0,
});

/** 読み取り元に無い項目を、同じ料理とみなす登録済みの料理の値で埋める。違いとして扱わないため */
function keepRegistered(record: ImportedMenuItem, row: DraftRow, item: ExistingMenuItem, choice: MenuChoice | null) {
	const kept: Partial<ImportedMenuItem> = {};
	for (const [field, columns] of Object.entries(MENU_COLUMNS) as [keyof ImportedMenuItem, readonly string[]][])
		if (!columns.some((column) => row.fields.includes(column))) Object.assign(kept, { [field]: item[field] });
	// 価格の欄に書かれることがある項目。書かれていない場合は、登録済みの値を削除しない
	if (record.priceNote === null && !row.fields.includes("price_note")) kept.priceNote = item.priceNote;
	if (record.sizes.length === 0 && !row.fields.includes("sizes")) kept.sizes = item.sizes;
	if (choice === "lunch") delete kept.servingSlots;
	const filled = { ...record, ...kept };
	// 一方の時間帯だけに提供する料理に残っている価格は、番号の無い行では使わない（planMenus.ts の compare と同じ）
	const isHiddenLunch = !row.fields.includes("lunch_price") && item.servingSlots.length === 1;
	if (isHiddenLunch && record.itemId !== item.id) return { ...filled, lunchPriceAmount: null };
	// 一方の時間帯だけの行は、価格を 1 つだけ持つ
	if (filled.servingSlots.length === 1) return { ...filled, lunchPriceAmount: null };
	return filled.lunchPriceAmount === filled.priceAmount ? { ...filled, lunchPriceAmount: null } : filled;
}

/** 同じ料理とみなす登録済みの料理。1 件に決まらない場合は undefined */
type Registered = {
	byId: ReadonlyMap<string, ExistingMenuItem>;
	byName: ReadonlyMap<string, readonly ExistingMenuItem[]>;
};
function matchOf(row: DraftRow, { byId, byName }: Registered): ExistingMenuItem | undefined {
	const numbered = byId.get(row.extra.itemId ?? "");
	if (numbered) return numbered;
	const named = byName.get(nameKey(row.name)) ?? [];
	const same = row.fields.includes("description")
		? named.filter(({ description }) => description === row.description)
		: named;
	return same.length === 1 ? same[0] : undefined;
}

/** 行番号は 1 から。計画の中だけで使う */
function runPlan(
	rows: readonly DraftRow[],
	existing: readonly ExistingMenuItem[],
	registered: Registered,
	choiceOf: (row: DraftRow) => MenuChoice | null,
): MenuImportPlan {
	const fields = [...new Set(rows.flatMap((row) => row.fields))];
	const choices: Record<number, MenuChoice> = {};
	const records = rows.map((row, index): ImportRow<ImportedMenuItem> => {
		const choice = choiceOf(row);
		if (choice) choices[index + 1] = choice;
		const item = matchOf(row, registered);
		// ランチの行で «価格を更新する» を選択した場合は、時間帯を分けずに、料理の価格を更新する。ランチの価格だけの変更は «ランチの価格として加える» とする
		const isWholePrice =
			choice === "update" && isLunchOnly(row) && item?.lunchPriceAmount === null && item.servingSlots.length !== 1;
		const source = isWholePrice
			? { ...row, servingSlots: item.servingSlots, fields: row.fields.filter((field) => field !== "serving_slots") }
			: row;
		const own = recordOf(source, choice);
		const record = item ? keepRegistered(own, source, item, choice) : own;
		return {
			rowNo: index + 1,
			key: JSON.stringify([record.itemId, record.sectionName, nameKey(record.name), record.servingSlots]),
			record,
			skipReason: null,
			notes: row.unread.map((field) => ({ level: "check", field, code: "required_missing", before: "-", after: null })),
		};
	});
	const { length: data } = rows;
	return planMenuImport({
		counts: { total: data, data, header: 0, before: 0, blank: 0, footer: 0, repeatedHeader: 0 },
		map: {
			version: 1,
			kind: "menus",
			signature: "",
			columns: fields.map((field, index) => ({ index, header: field, field })),
		},
		rows: records,
		existing,
		choices,
	});
}

const onlySlot = (slots: readonly ServingSlot[]): ServingSlot | null => (slots.length === 1 ? slots[0] : null);
const comparedOf = (item: Compared): Compared => ({
	sectionName: item.sectionName,
	description: item.description,
	priceAmount: item.priceAmount,
	lunchPriceAmount: item.lunchPriceAmount,
	servingSlots: item.servingSlots,
	priceIncludesTax: item.priceIncludesTax,
});

/** ランチの行とディナーの行を、1 品にまとめたか */
function joinedWith(action: Action, row: DraftRow, lead: DraftRow | undefined, item: MenuItem | undefined) {
	const slot = onlySlot(row.servingSlots);
	if (slot === null) return false;
	if (action.type === "into_row" && lead) {
		const other = onlySlot(lead.servingSlots);
		return other !== null && other !== slot;
	}
	return (
		action.type === "update" &&
		item !== undefined &&
		item.servingSlots.length === 1 &&
		servedSlots(action.patch.servingSlots ?? item.servingSlots).length === 2
	);
}

/**
 * 料理名と説明が同じで、価格だけが違う行。同じ料理の価格の違い（ランチとディナーなど）か、別の料理かを区別できない。
 * 別の料理として登録すると、同じ料理がお客様に 2 件表示されるため、店舗が選択するまで登録しない
 */
export const isNamesake = ({ reason, incoming, current }: RowCheck): boolean =>
	reason === "same_name" && incoming.description === current.description;

/** 店舗が選択しない場合の扱い */
const DEFAULTS: Partial<Record<RowCheck["reason"], RowChoice>> = {
	same_name: "new",
	section_differs: "join",
	joined: "join",
};

export function planReading(rows: readonly DraftRow[], catalog: Catalog): ReadingPlan {
	const sectionNames = new Map(catalog.sections.map(({ id, name }) => [id, name]));
	const existing = catalog.items.map((item) => existingOf(item, sectionNames));
	const byName = new Map<string, ExistingMenuItem[]>();
	for (const item of existing) {
		const key = nameKey(item.name);
		byName.set(key, [...(byName.get(key) ?? []), item]);
	}
	const registered: Registered = { byId: new Map(existing.map((item) => [item.id, item])), byName };
	const items = new Map(catalog.items.map((item) => [item.id, item]));
	const named = rows.filter(({ name }) => name.trim() !== "");
	const isReady = (row: DraftRow) => !isWaiting(row) && !lacksDinner(row);

	const before = runPlan(named, existing, registered, () => null);
	const checksOf = ({ checks, actions }: MenuImportPlan): Map<number, RowCheck> => {
		const found = new Map(checks.map((check) => [check.rowNo, toCheck(check, named[check.rowNo - 1], existing)]));
		for (const action of actions) {
			const row = named[action.rowNo - 1];
			const lead = action.type === "into_row" ? named[action.intoRowNo - 1] : undefined;
			const item = action.type === "update" ? items.get(action.targetId) : undefined;
			if (found.has(action.rowNo) || !joinedWith(action, row, lead, item)) continue;
			const current = lead ? recordOf(lead, null) : existing.find(({ id }) => id === item?.id);
			if (current)
				found.set(action.rowNo, {
					reason: "joined",
					isHeld: false,
					choices: ["join", "new"],
					value: null,
					incoming: comparedOf(recordOf(row, null)),
					current: comparedOf(current),
					isRegistered: lead === undefined,
					updates: "all",
				});
		}
		return found;
	};
	const firstChecks = checksOf(before);
	/** 価格だけが違う同じ名前の行のうち、店舗が扱いを選択していないもの */
	const namesakes = new Map<string, RowCheck>();
	// 確認が残っている行は登録しないため、ほかの行とまとめる対象からも除く
	const runChosen = () =>
		runPlan(named, existing, registered, (row) => (isReady(row) && !namesakes.has(row.id) ? row.choice : "skip"));
	let plan = runChosen();
	let checks = checksOf(plan);
	for (;;) {
		const found = [...checks].filter(
			([rowNo, check]) => named[rowNo - 1].choice === null && !check.isHeld && isNamesake(check),
		);
		if (found.length === 0) break;
		for (const [rowNo, check] of found) namesakes.set(named[rowNo - 1].id, check);
		plan = runChosen();
		checks = checksOf(plan);
	}

	const creates: NewDish[] = [];
	const updates: DishUpdate[] = [];
	const plans = new Map<string, RowPlan>();
	const actionOf = new Map(plan.actions.map((action) => [action.rowNo, action]));
	const joinedLeads = new Set<number>();
	for (const action of plan.actions)
		if (
			action.type === "into_row" &&
			joinedWith(action, named[action.rowNo - 1], named[action.intoRowNo - 1], undefined)
		)
			joinedLeads.add(action.intoRowNo);

	named.forEach((row, index) => {
		const rowNo = index + 1;
		const action = actionOf.get(rowNo)!;
		const namesake = namesakes.get(row.id);
		const isHeldByRow = !isReady(row) || namesake !== undefined;
		const found =
			namesake ?? checks.get(rowNo) ?? (row.choice !== null || isHeldByRow ? firstChecks.get(rowNo) : undefined);
		const check = found
			? { ...found, value: row.choice ?? (isHeldByRow ? null : (DEFAULTS[found.reason] ?? null)) }
			: null;
		const base = {
			check,
			followUps: [],
			target: null,
			category: undefined,
			prices: null,
			keptLunch: row.lunchPrice === null && check?.isRegistered ? check.incoming.lunchPriceAmount : null,
			changed: [],
		};
		if (isHeldByRow || (action.type === "skip" && action.reason === "needs_choice"))
			return void plans.set(row.id, { ...base, kind: "held" });
		if (action.type === "create") {
			creates.push({ row: withMergedCategory(row, rowNo, named, plan.actions), record: action.record });
			return void plans.set(row.id, { ...base, kind: "create", prices: joinedLeads.has(rowNo) ? action.record : null });
		}
		if (action.type === "update" || action.type === "unchanged") {
			const item = items.get(action.targetId)!;
			const read = action.type === "update" ? patchOf(action.patch, item) : {};
			const followUps = followUpsOf(action, item, read, row, check);
			const isLunchDropped = followUps.some(({ kind, value }) => kind === "lunch" && value === "drop");
			const patch = isLunchDropped ? { ...read, lunchPriceAmount: null } : read;
			const changed = changedFields(patch);
			const isAsking = followUps.some(({ value }) => value === null);
			if (changed.length > 0 && !isAsking) updates.push({ item, patch });
			return void plans.set(row.id, {
				...base,
				followUps,
				keptLunch: row.lunchPrice === null && row.choice !== "lunch" ? lunchOf(pricesAfter(item, patch)) : null,
				kind: isAsking ? "held" : changed.length > 0 ? "update" : "same",
				target: item.name,
				category: item.dishCategory?.name ?? null,
				prices: changed.includes("price") ? { ...comparedOf(action.record), ...pricesAfter(item, patch) } : null,
				changed,
			});
		}
		if (action.type === "into_row") {
			const lead = actionOf.get(action.intoRowNo);
			const record = lead && "record" in lead ? lead.record : null;
			// まとめる先の行が確認中の場合は、この行も登録されないため、画面に残す
			if (plans.get(named[action.intoRowNo - 1].id)?.kind === "held")
				return void plans.set(row.id, { ...base, kind: "held" });
			return void plans.set(row.id, {
				...base,
				kind: "joined",
				target: named[action.intoRowNo - 1].name,
				prices: check?.reason === "joined" || check?.reason === "section_differs" ? record : null,
			});
		}
		plans.set(row.id, { ...base, kind: "skipped" });
	});
	for (const row of rows)
		if (!plans.has(row.id))
			plans.set(row.id, {
				kind: "held",
				check: null,
				followUps: [],
				target: null,
				category: undefined,
				prices: null,
				keptLunch: null,
				changed: [],
			});
	const counts = { held: 0, create: 0, update: 0, same: 0, joined: 0, skipped: 0 };
	for (const { kind } of plans.values()) counts[kind] += 1;
	return { rows: plans, creates, updates, counts };
}

function followUpsOf(
	action: Extract<Action, { type: "update" | "unchanged" }>,
	item: MenuItem,
	patch: Partial<ImportedMenuItem>,
	{ answers }: DraftRow,
	check: RowCheck | null,
): FollowUp[] {
	const after = pricesAfter(item, patch);
	const lunch = lunchPriceOf(after);
	// 価格の違いを示した行では、ランチの価格も示した上で、店舗が更新を選択している
	const isLeft = check?.reason !== "price_differs" && lunch !== null && lunchCheckOf(item, after) === "left";
	const sizes = action.kept.find(({ field }) => field === "sizes")?.incoming as ImportedMenuItem["sizes"] | undefined;
	const isSizesKept = sizes !== undefined && inheritSizeSlots(sizes, sizesOf(item)) === null;
	return [
		...(isLeft
			? [
					{
						kind: "lunch" as const,
						lunch,
						price: after.priceAmount,
						isBoth: servesBoth(after),
						value: answers?.lunch ?? null,
					},
				]
			: []),
		...(isSizesKept ? [{ kind: "sizes" as const, value: answers?.sizes ?? null }] : []),
	];
}

/** まとめた行で料理の種類を確定している場合は、その種類を使う */
function withMergedCategory(row: DraftRow, rowNo: number, rows: readonly DraftRow[], actions: readonly Action[]) {
	if (row.category) return row;
	const merged = actions.find(
		(action) => action.type === "into_row" && action.intoRowNo === rowNo && rows[action.rowNo - 1].category,
	);
	return merged ? { ...row, category: rows[merged.rowNo - 1].category } : row;
}

function toCheck(check: MenuCheck, row: DraftRow, existing: readonly ExistingMenuItem[]): RowCheck {
	const current = check.current ?? check.incoming;
	const isSame = (item: ExistingMenuItem) =>
		nameKey(item.name) === nameKey(check.name) &&
		item.description === current.description &&
		item.priceAmount === current.priceAmount &&
		item.lunchPriceAmount === current.lunchPriceAmount;
	const item = existing.find(isSame);
	const isDinnerServed = servedSlots(current.servingSlots).includes("dinner");
	// ランチのみの料理では、«価格を更新する» と同じ結果になる
	const choices: RowChoice[] = check.choices.filter((choice) => choice !== "lunch" || isDinnerServed);
	if (check.reason === "section_differs") choices.unshift("join");
	// ランチの価格を登録済みの料理では、どちらを選択してもランチの価格の更新になる
	if (row.servingSlots.length === 1 && current.lunchPriceAmount !== null && choices.includes("lunch"))
		choices.splice(choices.indexOf("lunch"), 1);
	// 時間帯の書かれていない行は、ランチのメニューの価格であることがある。店舗が選択した場合に、ランチの行として扱う
	const isLunchPossible =
		check.reason === "price_differs" &&
		!choices.includes("lunch") &&
		row.servingSlots.length !== 1 &&
		row.lunchPrice === null &&
		row.price !== null &&
		isDinnerServed;
	if (isLunchPossible) choices.splice(choices.indexOf("update") + 1, 0, "lunch");
	const slot = onlySlot(row.servingSlots);
	const isBoth = servesBoth(current);
	const updates: RowCheck["updates"] = !isBoth
		? "all"
		: slot === "lunch"
			? current.lunchPriceAmount === null
				? "both"
				: "lunch"
			: slot === "dinner" || (current.lunchPriceAmount !== null && !row.fields.includes("lunch_price"))
				? "dinner"
				: "all";
	// ランチの行の価格で、ディナーの価格まで変わる選択肢を先に置かない
	if (updates === "both" && choices.includes("lunch")) {
		choices.splice(choices.indexOf("lunch"), 1);
		choices.unshift("lunch");
	}
	return {
		reason: check.reason,
		isHeld: check.isHeld,
		choices,
		value: null,
		incoming: {
			...check.incoming,
			priceIncludesTax: row.isTaxStated ? row.isTaxIncluded : (item?.priceIncludesTax ?? row.isTaxIncluded),
		},
		current: { ...current, priceIncludesTax: item?.priceIncludesTax ?? null },
		isRegistered: item !== undefined,
		updates,
	};
}

const isMenuLabel = (label: string): label is MenuLabel => (MENU_LABELS as readonly string[]).includes(label);
/** 登録できない変更を除く。料理の種類が未確定の料理は、公開できない */
function patchOf(patch: Partial<ImportedMenuItem>, item: MenuItem): Partial<ImportedMenuItem> {
	const { itemId: _id, allergenCandidates: _candidates, sortOrder: _order, ...rest } = patch;
	if (rest.isPublished && item.dishCategory === null) delete rest.isPublished;
	if (rest.labels) rest.labels = rest.labels.filter(isMenuLabel);
	return rest;
}
/** ランチの価格の欄を表示する料理に、別に登録しているランチの価格 */
const lunchOf = (item: ReturnType<typeof pricesAfter>) => (servesBoth(item) ? item.lunchPriceAmount : null);
const pricesAfter = (item: MenuItem, patch: Partial<ImportedMenuItem>) => ({
	priceAmount: patch.priceAmount === undefined ? item.priceAmount : patch.priceAmount,
	lunchPriceAmount: patch.lunchPriceAmount === undefined ? item.lunchPriceAmount : patch.lunchPriceAmount,
	servingSlots: patch.servingSlots ?? item.servingSlots,
});

const CHANGED: readonly (readonly [ChangedField, readonly (keyof ImportedMenuItem)[]])[] = [
	["name", ["name"]],
	["section", ["sectionName"]],
	["servingSlots", ["servingSlots"]],
	["price", ["priceAmount", "lunchPriceAmount"]],
	["priceTax", ["priceIncludesTax"]],
	["priceNote", ["priceNote"]],
	["description", ["description"]],
	["allergy", ["allergenStatus", "allergens", "mayContain"]],
	["takeoutPrice", ["takeoutPriceAmount"]],
	["deliveryPrice", ["deliveryPriceAmount"]],
	["alcohol", ["isAlcohol"]],
	["options", ["sizes"]],
	["labels", ["labels"]],
	["signature", ["isSignature"]],
	["languages", ["nameEn", "descriptionEn"]],
	["publishSetting", ["isPublished"]],
];
const changedFields = (patch: Partial<ImportedMenuItem>): ChangedField[] =>
	CHANGED.filter(([, fields]) => fields.some((field) => patch[field] !== undefined)).map(([name]) => name);

/** 読み取った行の位置を決める。登録済みの内容と同じ行は、読み取りの内容の確認も求めない */
export function placeRows(rows: readonly DraftRow[], catalog: Catalog, isArranging = false): DraftRow[] {
	const sectionNames = new Map(catalog.sections.map(({ id, name }) => [id, name]));
	const named = new Map(catalog.items.map((item) => [nameKey(item.name), existingOf(item, sectionNames)]));
	// 読み取り元に無い項目の注意（酒類の推定など）は、登録済みの料理では値を変えないため、確認を求めない
	const settled = rows.map((row) =>
		row.place === null && named.has(nameKey(row.name))
			? { ...row, notes: row.notes.filter(({ field }) => row.fields.includes(field)) }
			: row,
	);
	const plan = planReading(
		settled.map((row) => ({ ...row, issues: [], notes: [] })),
		catalog,
	);
	return settled.map((row) => {
		const { kind, check } = plan.rows.get(row.id)!;
		if (row.place === null && kind === "same") return { ...row, issues: [], notes: [], place: "same" };
		if (row.place === "check" && !isArranging) return row;
		const needsCheck = isWaiting(row) || kind === "held" || (check !== null && check.reason !== "joined");
		const place: RowPlace = needsCheck ? "check" : kind === "same" ? "same" : "ready";
		return row.place === place ? row : { ...row, place };
	});
}

// ---- 登録 ----

type SectionIds = ReadonlyMap<string, string>;
const sectionIdOf = (name: string | null, sectionIds: SectionIds) => sectionIds.get(name?.trim() ?? "") ?? null;
/** API に送信する値。record にある項目だけを入れる */
function valuesOf(
	record: Partial<ImportedMenuItem>,
	sectionIds: SectionIds,
	item: Pick<MenuItem, "translations" | "options"> = { translations: {}, options: [] },
): MenuItemChange {
	const set: MenuItemChange = {};
	const copy = <K extends keyof ImportedMenuItem & keyof MenuItemChange>(...keys: K[]) => {
		for (const key of keys) if (record[key] !== undefined) Object.assign(set, { [key]: record[key] });
	};
	copy("name", "description", "priceAmount", "lunchPriceAmount", "takeoutPriceAmount", "deliveryPriceAmount");
	copy("priceNote", "isAlcohol", "isSignature", "isPublished", "servingSlots", "labels");
	if (record.priceIncludesTax != null) set.priceIncludesTax = record.priceIncludesTax;
	if (record.sectionName !== undefined) set.sectionId = sectionIdOf(record.sectionName, sectionIds);
	if (record.allergenStatus !== undefined || record.allergens !== undefined || record.mayContain !== undefined)
		copy("allergenStatus", "allergens", "mayContain");
	if (record.nameEn !== undefined || record.descriptionEn !== undefined) {
		const english = item.translations.en;
		const name = record.nameEn === undefined ? english?.name : record.nameEn;
		const description = record.descriptionEn === undefined ? english?.description : record.descriptionEn;
		set.translations = {
			...item.translations,
			en: { ...(name ? { name } : {}), ...(description ? { description } : {}) },
		};
	}
	// 表に無い項目（選択できる時間帯）は、登録済みのサイズから引き継ぐ
	const slots = record.sizes && inheritSizeSlots(record.sizes, sizesOf(item));
	if (record.sizes && slots) {
		set.options = [
			...record.sizes.map((size, index) => ({
				kind: "size" as const,
				name: size.name,
				priceDelta: size.priceDelta,
				servingSlot: slots[index],
			})),
			...item.options.filter(({ kind }) => kind !== "size"),
		];
	}
	return set;
}

/** 更新する料理。アレルギーの 3 項目と、ランチとディナーの価格は、必ず一緒に送信する */
export function toItemEdits(updates: readonly DishUpdate[], sectionIds: SectionIds) {
	return updates.map(({ item, patch }) => {
		const isPriceChanged = patch.priceAmount !== undefined || patch.lunchPriceAmount !== undefined;
		const isAllergyChanged = [patch.allergenStatus, patch.allergens, patch.mayContain].some((one) => one !== undefined);
		const { allergenStatus, allergens, mayContain, priceAmount, lunchPriceAmount } = item;
		const whole: Partial<ImportedMenuItem> = {
			...(isPriceChanged ? { priceAmount, lunchPriceAmount } : {}),
			...(isAllergyChanged ? { allergenStatus, allergens, mayContain } : {}),
			...patch,
		};
		return { item, set: valuesOf(whole, sectionIds, item) };
	});
}

/** 登録する料理。再送しても 2 件にならないよう、ID は読み取った時のものを使い続ける */
export const toNewItems = (
	creates: readonly NewDish[],
	sectionIds: SectionIds,
	/** 料理の種類を確定した料理を公開する。確定していない料理は公開できない */
	isPublishing: boolean,
): NewMenuItem[] =>
	creates.map(({ row, record }) => ({
		...valuesOf({ ...record, labels: record.labels.filter(isMenuLabel) }, sectionIds),
		id: row.id,
		name: record.name,
		priceIncludesTax: record.priceIncludesTax ?? row.isTaxIncluded,
		dishCategoryId: row.category?.id ?? null,
		isPublished: isPublishing && row.category !== null,
	}));
