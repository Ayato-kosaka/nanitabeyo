import type { DishCategoryChoice } from "@shared/contracts/menus";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { apiFetch, storePath } from "../../lib/api";
import { useT } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { Button, Combobox, Field, useDebounced } from "../../ui";
import { menuMessages } from "./messages";

/** 一般向けの投稿画面と同じく、2 文字目から検索する */
const MIN_SEARCH = 2;

/** 料理カテゴリー。一般向けの投稿と同じ候補から 1 つ選ぶ。品目名から推定した候補も出すが、選ぶのは店舗 */
export function CategoryField({
	name = "",
	value,
	error,
	onChange,
}: {
	/** 品目名。渡すと、推定した候補を 1 つ出す */
	name?: string;
	value: DishCategoryChoice | null;
	error: string | null;
	onChange: (value: DishCategoryChoice | null) => void;
}) {
	const t = useT(menuMessages);
	const { store } = useStore();
	const [text, setText] = useState("");
	const query = useDebounced(text.trim());
	const itemName = useDebounced(name.trim(), 400);
	const choices = useQuery({
		queryKey: ["dish-categories", store.id, query],
		enabled: query.length >= MIN_SEARCH,
		placeholderData: keepPreviousData,
		queryFn: ({ signal }) =>
			apiFetch<DishCategoryChoice[]>(storePath(store.id, "/dish-categories"), { query: { q: query }, signal }),
	});
	const suggestion = useQuery({
		queryKey: ["dish-categories", store.id, "suggestion", itemName],
		enabled: value === null && itemName.length >= MIN_SEARCH,
		queryFn: ({ signal }) =>
			apiFetch<DishCategoryChoice[]>(storePath(store.id, "/dish-categories/suggestion"), {
				query: { name: itemName },
				signal,
			}),
	});
	const suggested = value === null && text === "" ? suggestion.data?.[0] : undefined;
	return (
		<Field label={t("category")} isRequired hint={t("categoryHint")} error={error}>
			{value ? (
				<div className="flex min-h-tap items-center gap-2">
					<span className="text-body font-semibold">{value.name}</span>
					<Button variant="quiet" onClick={() => onChange(null)}>
						{t("categoryChange")}
					</Button>
				</div>
			) : (
				<>
					<Combobox
						text={text}
						onTextChange={setText}
						placeholder={t("categorySearch")}
						isLoading={choices.isLoading || query.length < MIN_SEARCH}
						items={(choices.data ?? []).map((choice) => ({ value: choice.id, label: choice.name }))}
						onSelect={(choice) => {
							onChange({ id: choice.value, name: choice.label });
							setText("");
						}}
					/>
					{suggested && (
						<Button className="w-fit" onClick={() => onChange(suggested)}>
							{t("categorySuggested", { name: suggested.name })}
						</Button>
					)}
				</>
			)}
		</Field>
	);
}
