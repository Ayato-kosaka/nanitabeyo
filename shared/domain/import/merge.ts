/**
 * #2194 «違う所だけ変える» ための、項目ごとの突き合わせ。
 *
 * 【設計】もう一度上げたファイルは、**前に上げたときの値（base）** と比べる。DB の今の値と比べると、
 * 店が手で直した所を «ファイルと違う» とみなして元へ戻してしまう。
 * - ファイルの値が前と同じ → 何もしない（店が直していてもそのまま）
 * - ファイルの値が変わり、DB は前の値のまま → 変える
 * - 両方が変わった → **店が直した方を残し、残したことを返す**
 */
import type { RowNote } from "./notes";

export type FieldRule = {
	/**
	 * value = 値ごと入れ替える / list = 増えた分・減った分だけ動かす / text = 前に足した文だけを入れ替える /
	 * sum = 増えた数だけ足す
	 */
	how: "value" | "list" | "text" | "sum";
	/** 同じ名前の組は、1 つでも店が直していたら全部そのままにする（日付と時刻がばらばらに変わらないように） */
	group?: string;
};
export type FieldRules<R> = Readonly<Partial<Record<keyof R & string, FieldRule>>>;

/** 店の値を残した項目 */
export type KeptField = { field: string; current: unknown; incoming: unknown };
export type FieldChanges<R> = { patch: Partial<R>; before: Partial<R>; kept: readonly KeptField[] };

export const isSameValue = (a: unknown, b: unknown): boolean =>
	a === b || (typeof a === "object" && typeof b === "object" && JSON.stringify(a) === JSON.stringify(b));

export const isEmptyValue = (value: unknown): boolean =>
	value === null || value === undefined || value === "" || (Array.isArray(value) && value.length === 0);

type Outcome = { type: "none" } | { type: "change"; value: unknown } | { type: "keep" };

function resolve(how: FieldRule["how"], base: unknown, current: unknown, next: unknown): Outcome {
	if (isSameValue(next, base) || isSameValue(next, current)) return { type: "none" };
	if (how === "sum") return { type: "change", value: Math.max(0, Number(current) + Number(next) - Number(base)) };
	if (how === "list") {
		const [was, now, wants] = [base, current, next] as (readonly unknown[])[];
		const removed = was.filter((item) => !wants.includes(item));
		const added = wants.filter((item) => !was.includes(item) && !now.includes(item));
		const value = [...now.filter((item) => !removed.includes(item)), ...added];
		return isSameValue(value, now) ? { type: "none" } : { type: "change", value };
	}
	if (isSameValue(current, base) || isEmptyValue(current)) return { type: "change", value: next };
	if (
		how === "text" &&
		typeof current === "string" &&
		typeof base === "string" &&
		base !== "" &&
		current.includes(base)
	)
		return { type: "change", value: current.replace(base, () => String(next ?? "")).trim() || null };
	return { type: "keep" };
}

export function threeWay<R extends object>(rules: FieldRules<R>, base: R, current: R, next: R): FieldChanges<R> {
	const fields = Object.entries(rules) as [keyof R & string, FieldRule][];
	const outcomes = fields.map(([field, rule]) => ({
		field,
		rule,
		outcome: resolve(rule.how, base[field], current[field], next[field]),
	}));
	const keptGroups = new Set(
		outcomes.filter(({ rule, outcome }) => rule.group && outcome.type === "keep").map(({ rule }) => rule.group),
	);
	const patch: Partial<R> = {};
	const before: Partial<R> = {};
	const kept: KeptField[] = [];
	for (const { field, rule, outcome } of outcomes) {
		if (outcome.type === "none") continue;
		if (outcome.type === "keep" || (rule.group && keptGroups.has(rule.group))) {
			kept.push({ field, current: current[field], incoming: next[field] });
			continue;
		}
		patch[field] = outcome.value as R[keyof R & string];
		before[field] = current[field];
	}
	return { patch, before, kept };
}

/**
 * #2393 確認の画面に表示した後に DB の値が変わった項目を、変更から外す。組の項目は、`threeWay` と同じく一緒に外す。
 * 外した項目の名前は `edited` に入る
 */
export function withoutEdited<R extends object>(
	rules: FieldRules<R>,
	{ patch, before }: Pick<FieldChanges<R>, "patch" | "before">,
	now: R,
	isSame: (field: keyof R & string, now: unknown, before: unknown) => boolean = (_field, a, b) => isSameValue(a, b),
): Pick<FieldChanges<R>, "patch" | "before"> & { edited: readonly (keyof R & string)[] } {
	const fields = Object.keys(patch) as (keyof R & string)[];
	const changed = new Set(fields.filter((field) => !isSame(field, now[field], before[field])));
	const groups = new Set([...changed].flatMap((field) => rules[field]?.group ?? []));
	const edited = fields.filter((field) => changed.has(field) || groups.has(rules[field]?.group ?? ""));
	const isLeft = ([field]: [string, unknown]) => !edited.includes(field as keyof R & string);
	return {
		patch: Object.fromEntries(Object.entries(patch).filter(isLeft)) as Partial<R>,
		before: Object.fromEntries(Object.entries(before).filter(isLeft)) as Partial<R>,
		edited,
	};
}

/** «読めなかった» の印から、項目 ← 列 をたどるための表 */
export type FieldColumns<R> = Readonly<Partial<Record<keyof R & string, readonly string[]>>>;
/** 読めなかったときに、空ではなく «ありそうな値» を入れている項目 */
const ASSUMED_FIELDS: ReadonlySet<string> = new Set(["importedVisitCount", "status"]);

/**
 * **«読めなかった» は «空にした» ではない。** 電話や値段の欄が壊れたファイルを上げ直したとき、読めなかった値を
 * そのまま比べると、台帳の正しい番号や値段を消してしまう。読めなかった項目は、前の値のままとみなす
 */
export function keepUnread<R extends object>(next: R, base: R, notes: readonly RowNote[], columns: FieldColumns<R>): R {
	const unread = new Set(
		notes
			.filter(({ level, code, before, after }) => {
				return level === "check" && before !== "" && (after === null || code === "status_unknown");
			})
			.map(({ field }) => field),
	);
	if (unread.size === 0) return next;
	const restored = { ...next };
	for (const [field, from] of Object.entries(columns) as [keyof R & string, readonly string[]][]) {
		const isBlank = isEmptyValue(next[field]) || (next[field] as unknown) === false || ASSUMED_FIELDS.has(field);
		if (isBlank && from.some((column) => unread.has(column))) restored[field] = base[field];
	}
	return restored;
}

/** 前の取り込みの控え（booking.import_rows）。もう一度上げたときの比べる元 */
export type PreviousRow<R> = {
	rowNo: number;
	key: string;
	/** 作った・足し込んだ先の ID */
	targetId: string;
	/** そのときファイルに書いてあった値 */
	record: R;
};
