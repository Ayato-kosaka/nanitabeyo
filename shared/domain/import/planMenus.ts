/**
 * #2194 料理の取り込みの計画。書き出したファイルを編集して取り込む使い方が主。
 *
 * 【設計】
 * - **ファイルに列がある項目だけ**を変える。価格だけの表を取り込んでも、説明や写真は消えない。
 * - 列があって空の欄は «消す»。ただしアレルギーは、店舗が確認済みのものを «未確認» へ戻さない。
 * - ファイルに無い料理は消さない（missingTargetIds に入れるだけ）。
 * - 番号の無い表で名前を変更した料理は «新しい料理» と «無くなった料理» になる。行の位置や価格から «名前の変更» と
 *   推定しない。推定を誤ると、確認済みのアレルギーが別の料理に付く。名前の変更には、番号の付いた書き出しを使う。
 */
import type { ColumnMap } from "./columns";
import type { ImportedMenuItem } from "./menus";
import { menuItemKey } from "./menus";
import { isSameValue, keepUnread, threeWay, type FieldRules, type KeptField, type PreviousRow } from "./merge";
import type { ImportRow } from "./notes";
import { followLeads, splitUsable, summarizePlan, toChangeAction, type ImportPlan, type PlanAction } from "./plan";
import type { TableCounts } from "./read";
import { nameKey } from "./text";

export type ExistingMenuItem = ImportedMenuItem & { id: string };

export type MenuPlanInput = {
	counts: TableCounts;
	map: ColumnMap;
	rows: readonly ImportRow<ImportedMenuItem>[];
	existing: readonly ExistingMenuItem[];
	previous?: readonly PreviousRow<ImportedMenuItem>[];
};

type MenuField = keyof ImportedMenuItem & string;

/** 項目 ← それを運ぶ列 */
const COLUMNS: Readonly<Partial<Record<MenuField, readonly string[]>>> = {
	sectionName: ["section"],
	name: ["name"],
	nameEn: ["name_en"],
	description: ["description"],
	descriptionEn: ["description_en"],
	priceAmount: ["price"],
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
	priceIncludesTax: "price",
	priceNote: "price",
	sizes: "price",
	allergenStatus: "allergen",
	allergens: "allergen",
	mayContain: "allergen",
};

function rulesFor(map: ColumnMap): FieldRules<ImportedMenuItem> {
	const used = new Set(map.columns.map(({ field }) => field));
	const rules: Partial<Record<MenuField, { how: "value"; group?: string }>> = {};
	for (const [field, columns] of Object.entries(COLUMNS) as [MenuField, readonly string[]][])
		if (columns.some((column) => used.has(column))) rules[field] = { how: "value", group: GROUPS[field] };
	return rules;
}

export type MenuImportPlan = ImportPlan<ImportedMenuItem> & {
	/** 税込か税抜か、ファイルのどこにも書いていない料理がある。店舗に 1 回確認し、convertMenus の priceIncludesTax に渡す */
	needsTaxAnswer: boolean;
};

export function planMenuImport(input: MenuPlanInput): MenuImportPlan {
	const { usable, skipped } = splitUsable(input.rows);
	const actions: PlanAction<ImportedMenuItem>[] = [...skipped];
	const rules = rulesFor(input.map);
	const hasColumn = (id: string) => input.map.columns.some(({ field }) => field === id);
	const [hasSizes, hasPrice] = [hasColumn("sizes"), hasColumn("price")];

	const byId = new Map(input.existing.map((item) => [item.id, item]));
	const byKey = new Map(input.existing.map((item) => [menuItemKey(item.sectionName, item.name), item]));
	const byName = new Map<string, ExistingMenuItem[]>();
	for (const item of input.existing) {
		const list = byName.get(nameKey(item.name));
		if (list) list.push(item);
		else byName.set(nameKey(item.name), [item]);
	}
	const previousByKey = new Map((input.previous ?? []).map((row) => [row.key, row]));

	const seen = new Map<string, { rowNo: number; record: ImportedMenuItem }>();
	const claimed = new Set<string>();
	const names = new Map<string, number>();
	for (const { record } of usable) names.set(nameKey(record.name), (names.get(nameKey(record.name)) ?? 0) + 1);
	for (const row of usable) {
		const { rowNo, record } = row;
		const twin = seen.get(row.key);
		if (twin && isSameValue({ ...twin.record, sortOrder: 0 }, { ...record, sortOrder: 0 })) {
			actions.push({ type: "into_row", rowNo, key: row.key, intoRowNo: twin.rowNo });
			continue;
		}
		// 名前が同じで価格が違う料理（グラスとボトルなど）。どちらも残す
		let key = row.key;
		for (let n = 2; seen.has(key); n += 1) key = `${row.key}#${n}`;
		seen.set(key, { rowNo, record });

		const before = previousByKey.get(key);
		const sameName = byName.get(nameKey(record.name)) ?? [];
		const target =
			(record.itemId ? byId.get(record.itemId) : undefined) ??
			(before ? byId.get(before.targetId) : undefined) ??
			byKey.get(menuItemKey(record.sectionName, record.name)) ??
			// 見出しだけを変えた・見出しの列が無い表。名前が両方で 1 つずつのときだけ同じ料理とみなす
			(sameName.length === 1 && names.get(nameKey(record.name)) === 1 ? sameName[0] : undefined);
		if (before && !byId.has(before.targetId)) {
			actions.push({ type: "skip", rowNo, reason: "removed_by_store" });
			continue;
		}
		if (!target || claimed.has(target.id)) {
			actions.push({ type: "create", rowNo, key, record, mergedRowNos: [] });
			continue;
		}
		claimed.add(target.id);
		// 前回の記録があれば «前のファイルからの違い» だけを、無ければ «登録済みの値との違い» を変える
		// サイズの列が無い表の «800円» は、サイズの削除を意味しない
		const base = before?.record ?? target;
		const next: ImportedMenuItem = keepUnread(
			{
				...record,
				sizes: hasSizes || record.sizes.length > 0 ? record.sizes : base.sizes,
				priceIncludesTax: record.priceIncludesTax ?? base.priceIncludesTax,
			},
			base,
			row.notes,
			COLUMNS,
		);
		const changes = threeWay(rules, base, target, next);
		const kept: KeptField[] = [...changes.kept];
		const hold = (fields: readonly MenuField[]) => {
			for (const field of fields) {
				if (field in changes.patch) kept.push({ field, current: target[field], incoming: record[field] });
				delete changes.patch[field];
				delete changes.before[field];
			}
		};
		if (changes.patch.allergenStatus === "unchecked") hold(["allergenStatus", "allergens", "mayContain"]);
		// 税抜の持ち帰りの価格だけの表を、税込の料理へ登録すると、税額の分だけ安く販売することになる
		if (!hasPrice && record.priceIncludesTax !== null && record.priceIncludesTax !== target.priceIncludesTax)
			hold(["takeoutPriceAmount", "deliveryPriceAmount"]);
		actions.push(toChangeAction({ rowNo, key, record: next }, target.id, { ...changes, kept }));
	}
	const settled = followLeads(actions);
	const summary = summarizePlan(settled, input.counts);
	const needsTaxAnswer = settled.some(
		(action) =>
			action.type === "create" && action.record.priceAmount !== null && action.record.priceIncludesTax === null,
	);
	return {
		actions: settled,
		summary: { ...summary, isReady: summary.isReady && !needsTaxAnswer },
		needsTaxAnswer,
		missingTargetIds: input.existing.map(({ id }) => id).filter((id) => !claimed.has(id)),
	};
}
