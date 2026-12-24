/**
 * #2194 «違う所だけ変える» ための、項目ごとの突き合わせ。
 *
 * 【設計】もう一度上げたファイルは、**前に上げたときの値（base）** と比べる。DB の今の値と比べると、
 * 店が手で直した所を «ファイルと違う» とみなして元へ戻してしまう。
 * - ファイルの値が前と同じ → 何もしない（店が直していてもそのまま）
 * - ファイルの値が変わり、DB は前の値のまま → 変える
 * - 両方が変わった → **店が直した方を残し、残したことを返す**
 */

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

/** 前の取り込みの控え（booking.import_rows）。もう一度上げたときの比べる元 */
export type PreviousRow<R> = {
	rowNo: number;
	key: string;
	/** 作った・足し込んだ先の ID */
	targetId: string;
	/** そのときファイルに書いてあった値 */
	record: R;
};
