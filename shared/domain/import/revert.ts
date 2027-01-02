/**
 * #2194 取り込みの取り消し。14 日のあいだ、«何人を消し、何人を残すか» を先に見せてから行う。
 *
 * 【設計】«後から人が直したか» は lock_no や更新日時ではなく **値** で見る。来店の集計のような
 * 裏の処理でも行は更新されるので、更新日時で見ると «直された» ばかりになって何も取り消せない。
 */
import { isSameValue } from "./merge";
import type { PlanAction } from "./plan";

export const IMPORT_REVERT_DAYS = 14;

/** 元のファイルを消す時刻でもある */
export const revertDeadline = (finishedAtMs: number) => finishedAtMs + IMPORT_REVERT_DAYS * 86_400_000;
export const canRevert = (finishedAtMs: number, nowMs: number) => nowMs < revertDeadline(finishedAtMs);

/** 流したときの控え 1 行 */
export type AppliedRow<R> = {
	rowNo: number;
	targetId: string;
	/** created なら取り消しで消す。updated なら前の値に戻す */
	type: "created" | "updated";
	/** 書いた値。created は全部の項目、updated は変えた項目だけ */
	after: Partial<R>;
	before: Partial<R>;
};

/** 計画から、取り消しに要る控えを作る。変えなかった行は控えに要らない */
export function toAppliedRows<R>(
	actions: readonly PlanAction<R>[],
	createdIds: Readonly<Record<number, string | undefined>>,
): AppliedRow<R>[] {
	return actions.flatMap((action): AppliedRow<R>[] => {
		if (action.type === "update")
			return [
				{ rowNo: action.rowNo, targetId: action.targetId, type: "updated", after: action.patch, before: action.before },
			];
		const targetId = action.type === "create" ? createdIds[action.rowNo] : undefined;
		if (action.type !== "create" || !targetId) return [];
		return [{ rowNo: action.rowNo, targetId, type: "created", after: action.record, before: {} }];
	});
}

export type CurrentTarget<R> = {
	id: string;
	/** いまの値。控えに無い項目は見ない */
	record: Partial<R>;
	/** 取り込みのあとに使われている（その客の予約が入った・その品がコースに付いた など） */
	isInUse: boolean;
};

export type RevertPlan<R> = {
	removeIds: readonly string[];
	restore: readonly { id: string; patch: Partial<R> }[];
	/** 残すもの。edited = 店が直した / in_use = もう使われている */
	keep: readonly { id: string; reason: "edited" | "in_use"; fields: readonly string[] }[];
	/** 取り消す前に «120 人を消し、3 人は残します» と見せる数 */
	summary: { remove: number; restore: number; keepEdited: number; keepInUse: number; alreadyGone: number };
};

/**
 * `ignore` は比べない項目。DB に列が無く、控えにしか無いもの（元の台帳の顧客番号など）を挙げる。
 * currentRecord に無い項目は、挙げなくても比べない。
 */
export function planRevert<R extends object>(
	applied: readonly AppliedRow<R>[],
	current: readonly CurrentTarget<R>[],
	/** 一緒に戻す項目の組。1 つでも店が直していたら、組の全部を残す（昼と夜の価格が、別の時点の値にならないように） */
	groups: readonly (readonly string[])[] = [],
): RevertPlan<R> {
	const byId = new Map(current.map((target) => [target.id, { ...target }]));
	const removeIds: string[] = [];
	const restore: { id: string; patch: Partial<R> }[] = [];
	const keep: { id: string; reason: "edited" | "in_use"; fields: string[] }[] = [];
	const summary = { remove: 0, restore: 0, keepEdited: 0, keepInUse: 0, alreadyGone: 0 };
	const editedFields = (row: AppliedRow<R>, target: CurrentTarget<R>) => {
		const fields = Object.keys(row.after) as (keyof R & string)[];
		const edited = fields.filter(
			(field) => field in target.record && !isSameValue(target.record[field], row.after[field]),
		);
		const together = groups.filter((group) => edited.some((field) => group.includes(field))).flat();
		return fields.filter((field) => edited.includes(field) || together.includes(field));
	};

	// 同じ客へ何度も足し込んでいたら、後から書いた順に戻す
	for (const row of [...applied].reverse()) {
		const target = byId.get(row.targetId);
		if (!target) {
			summary.alreadyGone += 1;
			continue;
		}
		const edited = editedFields(row, target);
		if (row.type === "created") {
			if (edited.length > 0) {
				keep.push({ id: target.id, reason: "edited", fields: edited });
				summary.keepEdited += 1;
			} else if (target.isInUse) {
				keep.push({ id: target.id, reason: "in_use", fields: [] });
				summary.keepInUse += 1;
			} else {
				removeIds.push(target.id);
				summary.remove += 1;
			}
			continue;
		}
		const fields = (Object.keys(row.after) as (keyof R & string)[]).filter((field) => !edited.includes(field));
		const patch: Partial<R> = {};
		for (const field of fields) patch[field] = row.before[field];
		if (fields.length > 0) {
			restore.push({ id: target.id, patch });
			target.record = { ...target.record, ...patch };
			summary.restore += 1;
		}
		if (edited.length > 0) {
			keep.push({ id: target.id, reason: "edited", fields: edited });
			summary.keepEdited += 1;
		}
	}
	return { removeIds, restore, keep, summary };
}
