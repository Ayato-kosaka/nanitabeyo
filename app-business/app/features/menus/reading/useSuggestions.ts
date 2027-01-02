import { MAX_ITEMS_PER_REQUEST, type CategorySuggestion, type DishCategoryChoice } from "@shared/contracts/menus";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { apiFetch, storePath } from "../../../lib/api";
import { useStore } from "../../../lib/store";
import { useDebounced } from "../../../ui";

/** 料理名からの、料理の種類の候補。確定は店舗が行う */
export function useSuggestions(names: readonly string[]) {
	const { store } = useStore();
	const wanted = useDebounced([...new Set(names.map((name) => name.trim()).filter(Boolean))].sort().join("\n"), 600);
	const query = useQuery({
		queryKey: ["dish-categories", store.id, "suggestions", wanted],
		enabled: wanted !== "",
		placeholderData: keepPreviousData,
		staleTime: Number.POSITIVE_INFINITY,
		queryFn: async ({ signal }) => {
			const list = wanted.split("\n");
			const found = new Map<string, DishCategoryChoice>();
			for (let from = 0; from < list.length; from += MAX_ITEMS_PER_REQUEST) {
				const suggestions = await apiFetch<CategorySuggestion[]>(storePath(store.id, "/dish-categories/suggestions"), {
					method: "POST",
					body: { names: list.slice(from, from + MAX_ITEMS_PER_REQUEST) },
					signal,
				});
				for (const { name, category } of suggestions) found.set(name, category);
			}
			return found;
		},
	});
	return { suggestionOf: (name: string) => query.data?.get(name.trim()) ?? null, isFailed: query.isError };
}
