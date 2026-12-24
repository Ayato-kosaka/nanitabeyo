import type { DishCategoryChoice } from "@shared/contracts/menus";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { apiFetch, storePath } from "../../lib/api";
import { useT } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { Button, Combobox, Field, useDebounced } from "../../ui";
import { menuMessages } from "./messages";

/** 料理の種類。品を足すと名前から自動で当たるので、違うときだけ直す */
export function CategoryField({
	value,
	onChange,
}: {
	value: DishCategoryChoice | null;
	onChange: (value: DishCategoryChoice | null) => void;
}) {
	const t = useT(menuMessages);
	const { store } = useStore();
	const [text, setText] = useState("");
	const query = useDebounced(text.trim());
	const choices = useQuery({
		queryKey: ["dish-categories", store.id, query],
		enabled: query !== "",
		placeholderData: keepPreviousData,
		queryFn: ({ signal }) =>
			apiFetch<DishCategoryChoice[]>(storePath(store.id, "/dish-categories"), { query: { q: query }, signal }),
	});
	return (
		<Field label={t("category")} hint={t("categoryHint")}>
			{value ? (
				<div className="flex min-h-tap items-center gap-2">
					<span className="text-body font-semibold">{value.name}</span>
					<Button variant="quiet" onClick={() => onChange(null)}>
						{t("categoryClear")}
					</Button>
				</div>
			) : (
				<Combobox
					text={text}
					onTextChange={setText}
					placeholder={t("categorySearch")}
					isLoading={choices.isLoading}
					items={(choices.data ?? []).map((choice) => ({ value: choice.id, label: choice.name }))}
					onSelect={(choice) => {
						onChange({ id: choice.value, name: choice.label });
						setText("");
					}}
				/>
			)}
		</Field>
	);
}
