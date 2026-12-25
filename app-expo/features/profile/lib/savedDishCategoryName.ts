import type { DishCategory } from "@/stores/useDishCategoriesStore";

/** 保存した料理の名称。表示言語の名称が無い場合は英語で表示する */
export const savedDishCategoryName = ({ labels, label_en }: DishCategory, locale: string): string =>
	(labels as Record<string, string> | null)?.[locale.split("-")[0]!] ?? label_en;
