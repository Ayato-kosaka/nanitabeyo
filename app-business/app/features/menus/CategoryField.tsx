import type { CategorySuggestion, DishCategoryChoice } from "@shared/contracts/menus";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Check } from "lucide-react";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { apiFetch, storePath } from "../../lib/api";
import { useT } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { Badge, Button, Combobox, Field, useDebounced } from "../../ui";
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
	saved = null,
	effect,
}: {
	/** 料理名。渡すと候補を表示する */
	name?: string;
	value: DishCategoryChoice | null;
	error: string | null;
	onChange: (value: DishCategoryChoice | null) => void;
	isRequired?: boolean;
	/** 保存済みの種類。渡すと、新しい種類を選択するまで、保存済みの種類のままとする */
	saved?: DishCategoryChoice | null;
	/** saved の種類を変更したときの影響。新しい種類を選択した後に表示する */
	effect?: ReactNode;
}) {
	const t = useT(menuMessages);
	const [isPicking, setIsPicking] = useState(false);
	const picker = useRef<HTMLDivElement>(null);
	// 描画と同時に移す。次の描画まで待つと、入力を始めた欄から焦点が外れ、候補の一覧が閉じる
	useLayoutEffect(() => {
		if (isPicking) picker.current?.focus();
	}, [isPicking]);
	const isOpen = value === null || isPicking;
	const isChanged = saved !== null && value?.id !== saved.id;
	const choose = (choice: DishCategoryChoice) => {
		setIsPicking(false);
		onChange(choice);
	};
	const [text, setText] = useState("");
	const query = useDebounced(text.trim());
	const itemName = useDebounced(name.trim(), 400);
	const choices = useChoices(query, isOpen);
	const found = useCandidates(itemName, isOpen);
	const { isLoading, isReady } = found;
	const candidates = found.candidates.filter(({ id }) => id !== value?.id);
	return (
		<Field
			label={t("category")}
			isRequired={isRequired}
			hint={isChanged || isPicking ? undefined : t("categoryHint")}
			error={error}>
			<div className="flex flex-col gap-3">
				{value && (
					<div className="flex min-h-tap flex-wrap items-center gap-2">
						{!isChanged && <Check aria-hidden className="size-5 shrink-0 text-ok" />}
						<span className="text-body font-semibold">{value.name}</span>
						{isChanged && <Badge tone="warn">{t("notSavedYet")}</Badge>}
						{isPicking ? (
							<Button onClick={() => setIsPicking(false)}>{t("categoryKeep", { name: value.name })}</Button>
						) : (
							<Button
								variant={saved ? "secondary" : "quiet"}
								onClick={() => (saved ? setIsPicking(true) : onChange(null))}>
								{t("categoryChange")}
							</Button>
						)}
						{isChanged && !isPicking && (
							<Button onClick={() => onChange(saved)}>{t("categoryBack", { name: saved.name })}</Button>
						)}
					</div>
				)}
				{isOpen && (
					<div
						ref={picker}
						tabIndex={-1}
						className="flex flex-col gap-1.5 outline-none"
						// 入力欄の下に空きが無いと、候補の一覧が上に開き、料理名の欄を隠す
						onFocus={(event) =>
							event.target instanceof HTMLInputElement && event.target.scrollIntoView({ block: "center" })
						}>
						{candidates.length > 0 && (
							<div className="flex flex-wrap items-center gap-2">
								<span className="text-note text-ink-3">{t("categoryCandidate")}</span>
								{candidates.map((choice) => (
									<Button
										key={choice.id}
										aria-label={t("categoryPick", { name: choice.name })}
										onClick={() => choose(choice)}>
										{choice.name}
									</Button>
								))}
							</div>
						)}
						{isReady && !isLoading && found.candidates.length === 0 && (
							<p className="text-note text-ink-3">{t("categoryNone")}</p>
						)}
						<Combobox
							text={text}
							onTextChange={setText}
							placeholder={t(candidates.length > 0 ? "categorySearchMore" : "categorySearch")}
							isLoading={choices.isLoading || query.length < MIN_SEARCH}
							emptyText={t("categoryEmpty", { text: query })}
							items={(choices.data ?? []).map((choice) => ({ value: choice.id, label: choice.name }))}
							onSelect={(choice) => {
								choose({ id: choice.value, name: choice.label });
								setText("");
							}}
						/>
					</div>
				)}
				{isChanged && !isPicking && effect}
			</div>
		</Field>
	);
}
