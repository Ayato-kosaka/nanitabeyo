/**
 * #2246 料理の一覧の絞り込みと表示の規則（画面に依存しない部分）。
 *
 * 【設計】«ランチのみ» «ディナーのみ» は、一方の時間帯だけに提供する料理を抽出する。一般向けの絞り込みは終日の料理を
 * 両方に含めるが、店舗の一覧では «ランチのみの料理をまとめて非公開にする» のような一括の操作の対象を選ぶために使う。
 */
import { listingOf, type MenuItem } from "@shared/domain/menu";
import { stockChoiceOf } from "./serving";
import { slotChoiceOf } from "./slots";

/** 絞り込みの条件。複数を指定した場合は、すべてに一致する料理を抽出する */
export const FILTERS = {
	lunch: (item) => slotChoiceOf(item.servingSlots) === "lunch",
	dinner: (item) => slotChoiceOf(item.servingSlots) === "dinner",
	unpublished: (item) => !item.isPublished,
	noPhoto: (item) => !item.media.some(({ kind }) => kind === "photo"),
	// ランチだけ・ディナーだけの売り切れを含める
	soldOut: (item) => stockChoiceOf(item) !== "available",
	uncategorized: (item) => item.dishCategory === null,
	unpriced: (item) => item.priceAmount === null && !item.priceNote,
	unchecked: (item) => item.allergenStatus === "unchecked",
	outOfPeriod: (item, serviceDate) => ["upcoming", "ended"].includes(listingOf(item, serviceDate)),
} satisfies Record<string, (item: MenuItem, serviceDate: string) => boolean>;
export type Filter = keyof typeof FILTERS;
/** 一覧の上に常に表示する条件 */
export const MAIN_FILTERS = ["lunch", "dinner", "unpublished", "noPhoto", "soldOut", "uncategorized"] as const;
/** «ほかの条件» に入れる条件 */
export const MORE_FILTERS = ["unpriced", "unchecked", "outOfPeriod"] as const;

export const parseFilters = (raw: string | null): Filter[] =>
	(raw ?? "").split(",").filter((key): key is Filter => key in FILTERS);
export const matchesFilters = (item: MenuItem, filters: readonly Filter[], serviceDate: string) =>
	filters.every((filter) => FILTERS[filter](item, serviceDate));

/** 登録の状況。公開中の料理だけを数える（動画は写真の枚数に含めない） */
export function countsOf(items: readonly MenuItem[]) {
	const published = items.filter((item) => item.isPublished);
	return {
		all: items.length,
		published: published.length,
		priced: published.filter((item) => item.priceAmount !== null).length,
		photos: published.reduce((sum, item) => sum + item.media.filter(({ kind }) => kind === "photo").length, 0),
	};
}
