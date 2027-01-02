import type { CategorySuggestion, DishCategoryChoice } from "@shared/contracts/menus";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Check } from "lucide-react";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Link, useLocation } from "react-router";
import { apiFetch, storePath } from "../../lib/api";
import { cx } from "../../lib/cx";
import { useT } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { Badge, Button, Combobox, Field, useDebounced } from "../../ui";
import { menuMessages } from "./messages";

/** 2 文字目から検索する。漢字は、鮨・鍋などの 1 文字の種類があるため、1 文字から検索する (#2397) */
const isSearchable = (text: string) => text.length >= 2 || /^\p{Script=Han}$/u.test(text);
const MAX_CANDIDATES = 4;
/** 種類が見つからないときに示す例。登録されている種類の名前だけを使う */
const EXAMPLES = ["categoryExample_1", "categoryExample_2", "categoryExample_3"] as const;

const useChoices = (query: string, isEnabled: boolean) => {
	const { store } = useStore();
	return useQuery({
		queryKey: ["dish-categories", store.id, query],
		enabled: isEnabled && isSearchable(query),
		placeholderData: keepPreviousData,
		queryFn: ({ signal }) =>
			apiFetch<DishCategoryChoice[]>(storePath(store.id, "/dish-categories"), { query: { q: query }, signal }),
	});
};
/** 料理名からの候補。推定した 1 件を先頭に、名前で検索した種類を続ける */
function useCandidates(name: string, isEnabled: boolean) {
	const { store } = useStore();
	const isReady = isEnabled && isSearchable(name);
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
	// すぐに入力できるように、検索の欄を選択する。描画と同時に移す（次の描画まで待つと、入力を始めた欄から焦点が外れ、候補の一覧が閉じる）
	useLayoutEffect(() => {
		if (isPicking) picker.current?.querySelector("input")?.focus();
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
	/** 検索の欄の下に示す状態。候補がある場合は、一覧で示す */
	const searchState = !isSearchable(text.trim())
		? null
		: query !== text.trim() || choices.isFetching
			? "searching"
			: choices.isError
				? "failed"
				: choices.data?.length === 0
					? "empty"
					: null;
	const examples = EXAMPLES.map((key) => t(key))
		.filter((example) => example !== value?.name && example !== query)
		.slice(0, 2);
	const { pathname } = useLocation();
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
						className="flex flex-col gap-1.5"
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
							// 候補が無い間は、一覧を開かず、欄の下に状態と次の操作を示す
							isLoading={!isSearchable(query) || !choices.data?.length}
							items={(choices.data ?? []).map((choice) => ({ value: choice.id, label: choice.name }))}
							onSelect={(choice) => {
								choose({ id: choice.value, name: choice.label });
								setText("");
							}}
						/>
						<p
							role="status"
							className={cx(
								"text-note empty:hidden",
								searchState === "failed" ? "font-semibold text-danger" : "text-ink-2",
							)}>
							{searchState === "searching" && !choices.data?.length && t("categorySearching")}
							{searchState === "failed" && t("categorySearchFailed")}
							{searchState === "empty" && (
								<>
									{t("categoryEmpty", { text: query, examples: examples.join(t("unsavedAnd")) })}
									<Link
										to="/app/help"
										state={{ from: pathname.replace(/[0-9a-f-]{36}/gi, ":id") }}
										className="font-medium text-link underline underline-offset-2">
										{t("categoryEmptyHelp")}
									</Link>
								</>
							)}
						</p>
					</div>
				)}
				{isChanged && !isPicking && effect}
			</div>
		</Field>
	);
}
