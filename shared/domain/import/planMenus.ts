/**
 * #2194 / #2377 料理の取り込みの計画。書き出したファイルを編集して取り込む使い方と、昼と夜のメニューを分けた表を扱う。
 *
 * 【設計】
 * - **ファイルに列がある項目だけ**を変える。価格だけの表を取り込んでも、説明や写真は消えない。
 * - 列があって空の欄は «消す»。ただしアレルギーは、店舗が確認済みのものを «未確認» へ戻さない。
 * - ファイルに無い料理は消さない（missingTargetIds に入れるだけ）。
 * - 番号の無い表で名前を変更した料理は «新しい料理» と «無くなった料理» になる。行の位置や価格から «名前の変更» と
 *   推定しない。推定を誤ると、確認済みのアレルギーが別の料理に付く。名前の変更には、番号の付いた書き出しを使う。
 *
 * 【設計】番号の無い表で、同じ料理とみなす条件（#2377）
 * - 名前と説明が同じ場合だけ、同じ料理とみなす（説明の列が無い表では、名前だけ）。説明が違う行は、別の料理として登録する。
 * - 昼だけの行と夜だけの行は、昼と夜で価格の違う 1 件にまとめる。見出しは夜の行のものを使う。
 *   片方だけ価格が無い場合は、時価か記入の漏れかを区別できないため、まとめない。
 * - 登録済みの料理と価格だけが違う行は、値上げ・別の商品・昼の価格のどれかを区別できないため、店舗が選ぶまで登録しない。
 *   ほかの行の登録は続ける。
 * - 昼と夜の一方の価格だけを変えるときは、もう一方の今の価格を変えない。
 * - 見出しだけが違う行は、登録済みとして扱い、見出しを変えない。同じ料理を 2 つの見出しに書いた表を取り込むたびに、
 *   見出しが入れ替わらないようにするため。同じ理由で、1 件の料理に 2 行以上あるときは、2 行目以降は価格だけを反映する。
 * - 同じ名前のサイズの件数が変わり、選択できる時間帯を引き継げない行は、サイズを変更せず、kept に入れる（sizes.ts）。
 */
import { SERVING_SLOTS, toStorePrices, type ServingSlot, type StorePrices } from "../menu";
import type { ColumnMap } from "./columns";
import type { ImportedMenuItem } from "./menus";
import { isSameSlots, isServedIn, onlySlotOf, priceIn } from "./menus";
import {
	isEmptyValue,
	isSameValue,
	keepUnread,
	threeWay,
	type FieldRules,
	type KeptField,
	type PreviousRow,
} from "./merge";
import type { ImportRow } from "./notes";
import {
	followLeads,
	splitUsable,
	summarizePlan,
	toChangeAction,
	type ImportPlan,
	type PlanAction,
	type UsableRow,
} from "./plan";
import type { TableCounts } from "./read";
import { inheritSizeSlots } from "./sizes";
import { nameKey } from "./text";

export type ExistingMenuItem = ImportedMenuItem & {
	id: string;
	/** sizes と同じ順の、選択できる時間帯。省略した場合は、すべて料理と同じ時間帯とみなす */
	sizeSlots?: readonly (ServingSlot | null)[];
};

/** 確認の画面での店舗の選択。update: 価格を更新する / lunch: 昼の価格として加える / new: 別の料理として登録する / skip: 登録しない */
export const MENU_CHOICES = ["update", "lunch", "new", "skip"] as const;
export type MenuChoice = (typeof MENU_CHOICES)[number];
/**
 * 店舗に確認する理由。
 * price_differs: 登録済みの料理と、価格だけが違う
 * one_slot_without_price: 更新すると、昼と夜の一方だけが価格なし（時価など）になる。1 件の料理では表せないため、
 *   画面は、登録済みの料理の提供の時間帯を一方にする変更（PATCH menu-items）の後に、もう一度確認する手順を示す
 * ambiguous: 同じ時間帯に、同じ名前の行、または登録済みの料理が 2 件以上あり、対象を決められない
 * same_name: 同じ名前の料理がある。説明も同じ場合は、別の料理かどうかを店舗が選ぶまで登録しない。説明が違う場合は、別の料理として登録する
 * section_differs: 昼と夜で見出しが違う料理を、夜の見出しで 1 件にまとめる
 */
export type MenuCheckReason =
	| "price_differs"
	| "one_slot_without_price"
	| "ambiguous"
	| "same_name"
	| "section_differs";
type CheckedValues = Pick<
	ImportedMenuItem,
	"sectionName" | "description" | "priceAmount" | "lunchPriceAmount" | "servingSlots"
>;
export type MenuCheck = {
	rowNo: number;
	name: string;
	reason: MenuCheckReason;
	/** 店舗が選ぶまで、この行を登録しない */
	isHeld: boolean;
	/** 選べるもの */
	choices: readonly MenuChoice[];
	/** ファイルの値と、比べた料理（登録済みの料理、または同じファイルの前の行）の値 */
	incoming: CheckedValues;
	current: CheckedValues | null;
};

export type MenuPlanInput = {
	counts: TableCounts;
	map: ColumnMap;
	rows: readonly ImportRow<ImportedMenuItem>[];
	existing: readonly ExistingMenuItem[];
	previous?: readonly PreviousRow<ImportedMenuItem>[];
	/** 行番号 → 店舗の選択 */
	choices?: Readonly<Record<number, MenuChoice | undefined>>;
};

type MenuField = keyof ImportedMenuItem & string;

/** 項目 ← それを運ぶ列。画面は、読み取り元に無い項目を登録済みの値のまま残すために使う（app-business の reading/plan.ts） */
export const MENU_COLUMNS: Readonly<Partial<Record<MenuField, readonly string[]>>> = {
	sectionName: ["section"],
	name: ["name"],
	nameEn: ["name_en"],
	description: ["description"],
	descriptionEn: ["description_en"],
	priceAmount: ["price"],
	lunchPriceAmount: ["lunch_price"],
	priceIncludesTax: ["price"],
	priceNote: ["price", "price_note"],
	sizes: ["price", "sizes"],
	takeoutPriceAmount: ["takeout_price"],
	deliveryPriceAmount: ["delivery_price"],
	isAlcohol: ["is_alcohol"],
	allergenStatus: ["allergen_status"],
	allergens: ["allergen_status"],
	mayContain: ["allergen_status"],
	labels: ["labels"],
	isSignature: ["is_signature"],
	servingSlots: ["serving_slots"],
	isPublished: ["is_hidden", "is_visible"],
};
const GROUPS: Readonly<Partial<Record<MenuField, string>>> = {
	priceAmount: "price",
	lunchPriceAmount: "price",
	priceIncludesTax: "price",
	priceNote: "price",
	sizes: "price",
	allergenStatus: "allergen",
	allergens: "allergen",
	mayContain: "allergen",
};
const PRICE_FIELDS = ["priceAmount", "lunchPriceAmount", "priceIncludesTax"] as const;

type MenuRules = { -readonly [K in keyof FieldRules<ImportedMenuItem>]: FieldRules<ImportedMenuItem>[K] };
function rulesFor(map: ColumnMap): MenuRules {
	const used = new Set(map.columns.map(({ field }) => field));
	const rules: MenuRules = {};
	for (const [field, columns] of Object.entries(MENU_COLUMNS) as [MenuField, readonly string[]][])
		if (columns.some((column) => used.has(column))) rules[field] = { how: "value", group: GROUPS[field] };
	return rules;
}

/** 昼と夜の両方に出す料理の、一方の時間帯の価格を変える。一方だけが価格なしになる場合は null */
function withSlotPrice(item: ImportedMenuItem, slot: ServingSlot, amount: number | null): StorePrices | null {
	const [lunch, dinner] = SERVING_SLOTS.map((one) => (one === slot ? amount : priceIn(item, one)));
	return (lunch === null) === (dinner === null) ? toStorePrices(lunch, dinner) : null;
}

/** まとめるときに、片方の行だけに書かれていれば使う項目。両方に違う値があれば、1 件にまとめない */
const FILLED: readonly MenuField[] = [
	"nameEn",
	"descriptionEn",
	"priceIncludesTax",
	"priceNote",
	"takeoutPriceAmount",
	"deliveryPriceAmount",
	"labels",
	"sizes",
];
/** 提供していない時間帯の行を、料理に加える。1 件では表せない場合は null */
function joinSlot(lead: ImportedMenuItem, row: ImportedMenuItem, slot: ServingSlot): ImportedMenuItem | null {
	const isConflicting = FILLED.some(
		(field) => !isEmptyValue(lead[field]) && !isEmptyValue(row[field]) && !isSameValue(lead[field], row[field]),
	);
	const isAllergenSame =
		row.allergenStatus === "unchecked" ||
		(row.allergenStatus === lead.allergenStatus &&
			isSameValue(row.allergens, lead.allergens) &&
			isSameValue(row.mayContain, lead.mayContain));
	const prices = withSlotPrice(lead, slot, priceIn(row, slot));
	if (isConflicting || !isAllergenSame || !prices) return null;
	const filled = Object.fromEntries(
		FILLED.filter((field) => isEmptyValue(lead[field]) && !isEmptyValue(row[field])).map((field) => [
			field,
			row[field],
		]),
	);
	return {
		...lead,
		...filled,
		...prices,
		servingSlots: SERVING_SLOTS,
		sectionName: slot === "dinner" ? (row.sectionName ?? lead.sectionName) : lead.sectionName,
		allergenCandidates: [...new Set([...lead.allergenCandidates, ...row.allergenCandidates])],
	};
}

export type MenuImportPlan = ImportPlan<ImportedMenuItem> & {
	/** 税込か税抜か、ファイルのどこにも書いていない料理がある。店舗に 1 回確認し、convertMenus の priceIncludesTax に渡す */
	needsTaxAnswer: boolean;
	/** 店舗が確認する行。行番号の順 */
	checks: readonly MenuCheck[];
};

/** 名前と説明を比べる料理。id があれば登録済みの料理、無ければこのファイルの行（rowNo）から登録する料理 */
type Known = { id: string | null; rowNo: number; item: ImportedMenuItem };
type Row = UsableRow<ImportedMenuItem>;
type Action<T extends PlanAction<ImportedMenuItem>["type"]> = Extract<PlanAction<ImportedMenuItem>, { type: T }>;
/** 登録済みの料理と、行の違い */
type Compared = {
	patch: Partial<ImportedMenuItem>;
	before: Partial<ImportedMenuItem>;
	kept: readonly KeptField[];
	isPriceChanged: boolean;
	/** 変更した後の価格。1 件の料理では表せない（昼と夜の一方だけが価格なしになる）場合は null */
	prices: StorePrices | null;
	/** ファイルの値。次に同じファイルを取り込むときの比較に使う */
	record: ImportedMenuItem;
	/** 昼だけ・夜だけの行の値を、昼と夜の両方に出す料理に反映する。両方の行なら null */
	addSlotTo: ((whole: ImportedMenuItem) => ImportedMenuItem) | null;
};

export function planMenuImport(input: MenuPlanInput): MenuImportPlan {
	const planner = new MenuPlanner(input);
	const { usable, skipped } = splitUsable(input.rows);
	planner.addAll(usable);
	const settled = followLeads([...skipped, ...planner.actions]);
	const summary = summarizePlan(settled, input.counts);
	const needsTaxAnswer = settled.some(
		(action) =>
			action.type === "create" && action.record.priceAmount !== null && action.record.priceIncludesTax === null,
	);
	return {
		actions: settled,
		summary: { ...summary, isReady: summary.isReady && !needsTaxAnswer },
		needsTaxAnswer,
		checks: planner.checks,
		missingTargetIds: input.existing.map(({ id }) => id).filter((id) => !planner.claimed.has(id)),
	};
}

class MenuPlanner {
	readonly actions: PlanAction<ImportedMenuItem>[] = [];
	readonly checks: MenuCheck[] = [];
	/** ファイルに行があった、登録済みの料理 */
	readonly claimed = new Set<string>();
	private readonly rules: MenuRules;
	private readonly columns: ReadonlySet<string | null>;
	private readonly byId = new Map<string, Known>();
	/** 名前と説明が同じ料理。registered は登録済みの料理だけ、byPrice は時間帯の価格も同じもの */
	private readonly same = new Map<string, Set<Known>>();
	private readonly registered = new Map<string, Set<Known>>();
	private readonly byPrice = new Map<string, Set<Known>>();
	/** 名前だけが同じ料理のうち、最初のもの */
	private readonly sameName = new Map<string, Known>();
	private readonly original: ReadonlyMap<string, ExistingMenuItem>;
	private readonly previousByKey: ReadonlyMap<string, PreviousRow<ImportedMenuItem>>;
	/** 同じ時間帯にある、同じ名前と説明の行の数。全く同じ行は 1 行と数える */
	private readonly sameRows = new Map<string, number>();
	/** 同じ時間帯に価格の違う行があり、どちらの価格かが決まっていない料理。ほかの時間帯の行をまとめない */
	private readonly unsettled = new Set<string>();
	private readonly creates = new Map<number, Action<"create">>();
	private readonly updates = new Map<string, Action<"update">>();

	constructor(private readonly input: MenuPlanInput) {
		this.rules = rulesFor(input.map);
		this.columns = new Set(input.map.columns.map(({ field }) => field));
		this.original = new Map(input.existing.map((item) => [item.id, item]));
		this.previousByKey = new Map((input.previous ?? []).map((row) => [row.key, row]));
		for (const { id, sizeSlots: _slots, ...item } of input.existing) {
			const known = { id, rowNo: 0, item };
			this.byId.set(id, known);
			this.remember(known);
		}
	}

	addAll(usable: readonly Row[]): void {
		const seen = new Map<string, Row>();
		const rows: Row[] = [];
		const numbers = new Map<string, number>();
		const settling = new Set<string>();
		for (const row of usable) {
			const twin = seen.get(row.key);
			if (twin && isSameValue({ ...twin.record, sortOrder: 0 }, { ...row.record, sortOrder: 0 })) {
				this.actions.push({ type: "into_row", rowNo: row.rowNo, key: row.key, intoRowNo: twin.rowNo });
				continue;
			}
			// 名前が同じで価格が違う料理（グラスとボトルなど）。どちらも残す
			const number = (numbers.get(row.key) ?? 0) + 1;
			numbers.set(row.key, number);
			const key = number === 1 ? row.key : `${row.key}#${number}`;
			if (!twin) seen.set(key, row);
			rows.push({ ...row, key });
			const same = sameRowKey(row.record);
			this.sameRows.set(same, (this.sameRows.get(same) ?? 0) + 1);
			if (this.input.choices?.[row.rowNo] === "skip") continue;
			if (settling.has(same)) this.unsettled.add(this.identityOf(row.record));
			settling.add(same);
		}
		for (const row of rows) this.add(row);
	}

	private identityOf = ({ name, description }: ImportedMenuItem) =>
		JSON.stringify([nameKey(name), this.columns.has("description") ? description : null]);

	/** 料理を登録・変更するたびに呼ぶ */
	private remember(known: Known): void {
		const { id, item } = known;
		const identity = this.identityOf(item);
		const add = (index: Map<string, Set<Known>>, key: string) => {
			const set = index.get(key);
			if (set) set.add(known);
			else index.set(key, new Set([known]));
		};
		add(this.same, identity);
		if (id !== null) add(this.registered, identity);
		for (const slot of [null, ...SERVING_SLOTS]) add(this.byPrice, priceKey(identity, slot, priceIn(item, slot)));
		const name = nameKey(item.name);
		if (!this.sameName.has(name)) this.sameName.set(name, known);
	}

	private add(row: Row): void {
		const { rowNo, key, record } = row;
		const choice = this.input.choices?.[rowNo];
		if (choice === "skip") return void this.actions.push({ type: "skip", rowNo, reason: "by_store" });
		// 書き出しに付けた番号があれば、どの料理かが決まる。同じ番号の 2 行目は、写して作った別の料理とみなす
		const numbered = record.itemId ? this.byId.get(record.itemId) : undefined;
		if (numbered?.id)
			return this.claimed.has(numbered.id) ? this.create(row) : this.change(row, numbered, numbered.item, true);

		const before = this.previousByKey.get(key);
		const again = before && this.byId.get(before.targetId);
		if (before && !again) return void this.actions.push({ type: "skip", rowNo, reason: "removed_by_store" });
		if (choice === "new") return this.create(row);
		if (before && again) return this.change(row, again, before.record);

		const slot = onlySlotOf(record);
		const identity = this.identityOf(record);
		const inSlot = (found: Iterable<Known> = []) =>
			this.preferSection(
				[...found].filter(
					({ item }) => this.identityOf(item) === identity && (slot === null || isServedIn(item, slot)),
				),
				record,
			);
		const registered = inSlot(this.registered.get(identity));
		// 価格を読めなかった行は、登録済みの価格のままとみなす
		const candidates = [
			...inSlot(this.byPrice.get(priceKey(identity, slot, record.priceAmount))),
			...(record.priceAmount === null ? registered : []),
		];
		const exact = candidates.find(({ item }) => !this.compare(row, item, item).isPriceChanged);
		if (exact) return this.change(row, exact, exact.item);
		const isRepeated = (this.sameRows.get(sameRowKey(record)) ?? 0) > 1;
		if (registered.length > 1 || (registered.length === 1 && isRepeated)) {
			for (const { id } of registered) if (id) this.claimed.add(id);
			return this.hold(row, "ambiguous", ["new", "skip"], registered[0].item);
		}
		if (registered.length === 1) return this.change(row, registered[0], registered[0].item);
		const same = this.same.get(identity);
		const [lead] = same?.size === 1 ? same : [];
		if (slot && lead && !this.unsettled.has(identity) && !isServedIn(lead.item, slot)) {
			const joined = joinSlot(lead.item, record, slot);
			if (joined) return this.join(row, lead, joined);
		}
		this.create(row);
	}

	/** 同じ見出しの料理があれば、それだけを対象にする */
	private preferSection(found: readonly Known[], { sectionName }: ImportedMenuItem): readonly Known[] {
		if (!this.columns.has("section")) return found;
		const own = found.filter(({ item }) => isSameSection(item.sectionName, sectionName));
		return own.length > 0 ? own : found;
	}

	/**
	 * 前回の値（base）・今の値（target）・ファイルの値を比べる。
	 * 番号の無い、昼だけ・夜だけの行は、その時間帯の価格だけを比べる。昼と夜の両方に出す料理の、提供の時間帯と、
	 * 昼の行の見出しは変えない。その行の空欄は、もう一方の時間帯の行に書かれていることがあるため、登録済みの値を消さない
	 */
	private compare(row: Row, base: ImportedMenuItem, target: ImportedMenuItem, isNumbered = false): Compared {
		const { record, notes } = row;
		const slot = isNumbered ? null : onlySlotOf(record);
		const isPartial = slot !== null && onlySlotOf(target) === null;
		const inRowSlot = (item: ImportedMenuItem): ImportedMenuItem =>
			isNumbered
				? item
				: {
						...item,
						priceAmount: priceIn(item, slot),
						lunchPriceAmount: slot === null && onlySlotOf(item) === null ? item.lunchPriceAmount : null,
					};
		const [from, now, read] = [base, target, record].map(inRowSlot);
		// サイズの列が無い表の «800円» は、サイズの削除を意味しない
		const next: ImportedMenuItem = keepUnread(
			{
				...read,
				sizes: this.columns.has("sizes") || record.sizes.length > 0 ? record.sizes : from.sizes,
				priceIncludesTax: record.priceIncludesTax ?? from.priceIncludesTax,
				servingSlots: isSameSlots(record.servingSlots, from.servingSlots) ? from.servingSlots : record.servingSlots,
			},
			from,
			notes,
			MENU_COLUMNS,
		);
		if (isPartial) for (const field of FILLED) if (isEmptyValue(next[field])) Object.assign(next, pick(from, [field]));
		const rules = { ...this.rules };
		if (!isNumbered && base === target) delete rules.sectionName;
		if (isPartial) delete rules.servingSlots;
		if (isPartial && slot === "lunch") delete rules.sectionName;
		const changes = threeWay(rules, from, now, next);
		const addSlotTo = isPartial
			? (whole: ImportedMenuItem): ImportedMenuItem => ({
					...whole,
					...withSlotPrice(whole, slot, next.priceAmount),
					sectionName: slot === "lunch" ? whole.sectionName : next.sectionName,
				})
			: null;
		const wanted = { ...now, ...changes.patch };
		const prices = isPartial
			? withSlotPrice(target, slot, wanted.priceAmount)
			: wanted.priceAmount === null && wanted.lunchPriceAmount !== null
				? null
				: toStorePrices(wanted.lunchPriceAmount ?? wanted.priceAmount, wanted.priceAmount);
		const { servingSlots: slots, priceAmount, lunchPriceAmount } = target;
		return {
			...changes,
			isPriceChanged: PRICE_FIELDS.some((field) => field in changes.patch),
			prices,
			record: addSlotTo
				? addSlotTo({ ...next, servingSlots: slots, priceAmount, lunchPriceAmount, sectionName: target.sectionName })
				: next,
			addSlotTo,
		};
	}

	private change(row: Row, known: Known, base: ImportedMenuItem, isNumbered = false): void {
		const { rowNo, key, record } = row;
		const { id, item: target } = known;
		// このファイルの前の行から登録する料理と同じ
		if (id === null) return void this.actions.push({ type: "into_row", rowNo, key, intoRowNo: known.rowNo });
		const isSecond = this.claimed.has(id);
		this.claimed.add(id);
		const compared = this.compare(row, base, target, isNumbered);
		const patch = { ...compared.patch };
		const before = { ...compared.before };
		const kept: KeptField[] = [...compared.kept];
		const hold = (fields: readonly MenuField[]) => {
			for (const field of fields) {
				if (field in patch) kept.push({ field, current: target[field], incoming: record[field] });
				delete patch[field];
				delete before[field];
			}
		};
		if (isSecond)
			for (const field of Object.keys(patch) as MenuField[]) if (GROUPS[field] !== "price") delete patch[field];
		if (patch.allergenStatus === "unchecked") hold(["allergenStatus", "allergens", "mayContain"]);
		// 税抜の持ち帰りの価格だけの表を、税込の料理へ登録すると、税額の分だけ安く販売することになる
		if (
			!this.columns.has("price") &&
			record.priceIncludesTax !== null &&
			record.priceIncludesTax !== target.priceIncludesTax
		)
			hold(["takeoutPriceAmount", "deliveryPriceAmount"]);

		if (patch.sizes && !this.canInheritSlots(id, patch.sizes)) hold(["sizes"]);

		if (compared.isPriceChanged && !isNumbered) {
			const isLunch = onlySlotOf(record) === "lunch";
			const choice = this.input.choices?.[rowNo];
			if (!compared.prices) return this.hold(row, "one_slot_without_price", ["new", "skip"], target);
			if (choice !== "update" && !(choice === "lunch" && isLunch))
				return this.hold(
					row,
					"price_differs",
					["update", ...(isLunch ? ["lunch" as const] : []), "new", "skip"],
					target,
				);
		}
		if (!compared.prices) hold(["priceAmount", "lunchPriceAmount", "priceNote", "sizes"]);
		else if (compared.isPriceChanged || "servingSlots" in patch)
			for (const field of ["priceAmount", "lunchPriceAmount"] as const) {
				delete patch[field];
				delete before[field];
				if (compared.prices[field] === target[field]) continue;
				patch[field] = compared.prices[field];
				before[field] = target[field];
			}
		this.push(row, known, id, { ...compared, patch, before, kept });
	}

	private canInheritSlots(id: string, sizes: ImportedMenuItem["sizes"]): boolean {
		const { sizes: known = [], sizeSlots = [] } = this.original.get(id) ?? {};
		const slotted = known.map(({ name }, index) => ({ name, servingSlot: sizeSlots[index] ?? null }));
		return inheritSizeSlots(sizes, slotted) !== null;
	}

	/** 昼と夜の行を、1 件の料理にまとめる */
	private join(row: Row, known: Known, joined: ImportedMenuItem): void {
		const { rowNo, key, record } = row;
		const { id, item } = known;
		if (this.columns.has("section") && !isSameSection(item.sectionName, record.sectionName))
			this.check(row, "section_differs", { isHeld: false, choices: ["new", "skip"] }, item);
		if (id === null) {
			const lead = this.creates.get(known.rowNo);
			if (lead) lead.record = joined;
			known.item = joined;
			this.remember(known);
			this.actions.push({ type: "into_row", rowNo, key, intoRowNo: known.rowNo });
			return;
		}
		this.claimed.add(id);
		const fields = (Object.keys(joined) as MenuField[]).filter((field) => !isSameValue(joined[field], item[field]));
		this.push(row, known, id, {
			patch: pick(joined, fields),
			before: pick(item, fields),
			kept: [],
			record: joined,
			addSlotTo: null,
		});
	}

	/** 登録済みの料理への変更。同じ料理への 2 行目以降の変更は、最初の変更にまとめる */
	private push(
		{ rowNo, key }: Row,
		known: Known,
		id: string,
		{ patch, before, kept, record, addSlotTo }: Omit<Compared, "isPriceChanged" | "prices">,
	): void {
		known.item = { ...known.item, ...patch };
		this.remember(known);
		const lead = this.updates.get(id);
		if (!lead || Object.keys(patch).length === 0) {
			const action = toChangeAction({ rowNo, key, record }, id, { patch, before, kept });
			if (action.type === "update") this.updates.set(id, action);
			return void this.actions.push(action);
		}
		const original = this.original.get(id) as ExistingMenuItem;
		const changed = [...new Set([...Object.keys(lead.patch), ...Object.keys(patch)] as MenuField[])].filter(
			(field) => !isSameValue(known.item[field], original[field]),
		);
		lead.patch = pick(known.item, changed);
		lead.before = pick(original, changed);
		lead.kept = [...lead.kept, ...kept];
		lead.record = addSlotTo ? addSlotTo(lead.record) : record;
		this.actions.push({ type: "into_row", rowNo, key, intoRowNo: lead.rowNo });
	}

	private create(row: Row): void {
		const { rowNo, key, record } = row;
		if (this.input.choices?.[rowNo] !== "new") {
			// #2397 価格だけが違う行は、グラスとボトルのような別の料理か、価格の変更・書き誤りかを決められない
			const [twin] = this.same.get(this.identityOf(record)) ?? [];
			if (twin) return this.hold(row, "same_name", ["new", "skip"], twin.item);
			const same = this.sameName.get(nameKey(record.name));
			if (same) this.check(row, "same_name", { isHeld: false, choices: ["new", "skip"] }, same.item);
		}
		const action: Action<"create"> = { type: "create", rowNo, key, record, mergedRowNos: [] };
		this.actions.push(action);
		this.creates.set(rowNo, action);
		this.remember({ id: null, rowNo, item: record });
	}

	private hold(row: Row, reason: MenuCheckReason, choices: readonly MenuChoice[], current: ImportedMenuItem): void {
		this.check(row, reason, { isHeld: true, choices }, current);
		this.actions.push({ type: "skip", rowNo: row.rowNo, reason: "needs_choice" });
	}

	private check(
		{ rowNo, record }: Row,
		reason: MenuCheckReason,
		{ isHeld, choices }: Pick<MenuCheck, "isHeld" | "choices">,
		current: ImportedMenuItem,
	): void {
		this.checks.push({
			rowNo,
			name: record.name,
			reason,
			isHeld,
			choices,
			incoming: pick(record, CHECKED) as CheckedValues,
			current: pick(current, CHECKED) as CheckedValues,
		});
	}
}

const CHECKED = ["sectionName", "description", "priceAmount", "lunchPriceAmount", "servingSlots"] as const;
const pick = (from: ImportedMenuItem, fields: readonly MenuField[]) =>
	Object.fromEntries(fields.map((field) => [field, from[field]])) as Partial<ImportedMenuItem>;
const priceKey = (identity: string, slot: ServingSlot | null, price: number | null) =>
	JSON.stringify([identity, slot, price]);
const isSameSection = (a: string | null, b: string | null) => nameKey(a ?? "") === nameKey(b ?? "");
const sameRowKey = (record: ImportedMenuItem) =>
	JSON.stringify([nameKey(record.name), record.description, onlySlotOf(record)]);
