import type { CategorySuggestion, DishCategoryChoice } from "@shared/contracts/menus";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Check } from "lucide-react";
import { useState } from "react";
import { apiFetch, storePath } from "../../lib/api";
import { useT } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { Button, Combobox, Field, useDebounced } from "../../ui";
import { menuMessages } from "./messages";

/** 一般向けの投稿画面と同じく、2 文字目から検索する */
const MIN_SEARCH = 2;
const MAX_CANDIDATES = 4;

const useChoices = (query: string, isEnabled: boolean) => {
	const { store } = useStore();
	return useQuery({
		queryKey: ["dish-categories", store.id, query],
		enabled: isEnabled && query.length >= MIN_SEARCH,
		placeholderData: keepPreviousData,
		queryFn: ({ signal }) =>
			apiFetch<DishCategoryChoice[]>(storePath(store.id, "/dish-categories"), { query: { q: query }, signal }),
	});
};
/** 料理名からの候補。推定した 1 件を先頭に、名前で検索した種類を続ける */
function useCandidates(name: string, isEnabled: boolean) {
	const { store } = useStore();
	const isReady = isEnabled && name.length >= MIN_SEARCH;
	const suggestion = useQuery({
		queryKey: ["dish-categories", store.id, "suggestion", name],
		enabled: isReady,
		queryFn: ({ signal }) =>
			apiFetch<CategorySuggestion[]>(storePath(store.id, "/dish-categories/suggestions"), {
				method: "POST",
				body: { names: [name] },
				signal,
			}),
	});
	const matches = useChoices(name, isReady);
	const found = [...(suggestion.data ?? []).map(({ category }) => category), ...(matches.data ?? [])];
	return {
		isReady,
		isLoading: isReady && (suggestion.isLoading || matches.isLoading),
		candidates: isReady
			? found.filter(({ id }, index) => found.findIndex((one) => one.id === id) === index).slice(0, MAX_CANDIDATES)
			: [],
	};
}

/** 料理の種類。料理名からの候補を表示し、決定は店舗が行う（推定した種類を自動で設定しない） */
export function CategoryField({
	name = "",
	value,
	error,
	onChange,
	isRequired = true,
}: {
	/** 料理名。渡すと候補を表示する */
	name?: string;
	value: DishCategoryChoice | null;
	error: string | null;
	onChange: (value: DishCategoryChoice | null) => void;
	isRequired?: boolean;
}) {
	const t = useT(menuMessages);
	const [text, setText] = useState("");
	const query = useDebounced(text.trim());
	const itemName = useDebounced(name.trim(), 400);
	const choices = useChoices(query, value === null);
	const { candidates, isLoading, isReady } = useCandidates(itemName, value === null);
	return (
		<Field label={t("category")} isRequired={isRequired} hint={t("categoryHint")} error={error}>
			{value ? (
				<div className="flex min-h-tap items-center gap-2">
					<Check aria-hidden className="size-5 shrink-0 text-ok" />
					<span className="text-body font-semibold">{value.name}</span>
					<Button variant="quiet" onClick={() => onChange(null)}>
						{t("categoryChange")}
					</Button>
				</div>
			) : (
				<>
					{candidates.length > 0 && (
						<div className="flex flex-wrap items-center gap-2">
							<span className="text-note text-ink-3">{t("categoryCandidate")}</span>
							{candidates.map((choice) => (
								<Button
									key={choice.id}
									aria-label={t("categoryPick", { name: choice.name })}
									onClick={() => onChange(choice)}>
									{choice.name}
								</Button>
							))}
						</div>
					)}
					{isReady && !isLoading && candidates.length === 0 && (
						<p className="text-note text-ink-3">{t("categoryNone")}</p>
					)}
					<Combobox
						text={text}
						onTextChange={setText}
						placeholder={t(candidates.length > 0 ? "categorySearchMore" : "categorySearch")}
						isLoading={choices.isLoading || query.length < MIN_SEARCH}
						items={(choices.data ?? []).map((choice) => ({ value: choice.id, label: choice.name }))}
						onSelect={(choice) => {
							onChange({ id: choice.value, name: choice.label });
							setText("");
						}}
					/>
				</>
			)}
		</Field>
	);
}
