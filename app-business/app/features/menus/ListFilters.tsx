import type { MenuItem } from "@shared/domain/menu";
import { ChevronDown } from "lucide-react";
import { cx } from "../../lib/cx";
import type { ReactNode } from "react";
import { useT } from "../../lib/i18n";
import { Menu, SearchField } from "../../ui";
import { FILTERS, MAIN_FILTERS, MORE_FILTERS, type Filter } from "./catalog";
import { listMessages } from "./listMessages";
import { LINK_BORDER, LINK_TEXT, LINK_TINT } from "./tone";

const CHIP = "inline-flex min-h-tap shrink-0 items-center gap-1.5 rounded-m border px-2.5 text-note whitespace-nowrap";
const chip = (isOn: boolean) =>
	cx(
		CHIP,
		isOn
			? cx(LINK_BORDER, LINK_TINT, LINK_TEXT, "font-semibold")
			: "border-line-input text-ink-2 hover-fine:bg-surface-2",
	);

/** 検索と絞り込み。条件は同時に指定でき、すべてに一致する料理を表示する */
export function ListFilters({
	items,
	serviceDate,
	text,
	filters,
	onText,
	onFilters,
	action,
}: {
	items: readonly MenuItem[];
	serviceDate: string;
	text: string;
	filters: readonly Filter[];
	onText: (text: string) => void;
	onFilters: (filters: Filter[]) => void;
	/** 検索の右に置く操作 */
	action?: ReactNode;
}) {
	const t = useT(listMessages);
	const countOf = (filter: Filter) => items.filter((item) => FILTERS[filter](item, serviceDate)).length;
	const toggle = (filter: Filter) =>
		onFilters(filters.includes(filter) ? filters.filter((one) => one !== filter) : [...filters, filter]);
	const more = MORE_FILTERS.filter((filter) => filters.includes(filter));
	return (
		<div className="flex flex-col gap-2.5 border-b border-line px-[18px] py-3 max-md:px-4">
			<div className="flex items-center gap-2">
				<SearchField
					label={t("search")}
					placeholder={t("searchHint")}
					value={text}
					onChange={onText}
					className="min-w-0 flex-1 max-w-[420px]"
				/>
				{action}
			</div>
			<div
				role="group"
				aria-label={t("filters")}
				className="-mx-4 flex gap-2 overflow-x-auto px-4 [scrollbar-width:none] md:mx-0 md:flex-wrap md:px-0">
				{MAIN_FILTERS.map((filter) => {
					const isOn = filters.includes(filter);
					return (
						<button
							key={filter}
							type="button"
							aria-pressed={isOn}
							onClick={() => toggle(filter)}
							className={chip(isOn)}>
							{t(`filter_${filter}`)}
							<span className={cx("tabular-nums", !isOn && "text-ink-3")}>{countOf(filter)}</span>
						</button>
					);
				})}
				<Menu
					label={t("moreFilters")}
					align="end"
					groups={[
						{
							items: MORE_FILTERS.map((filter) => ({
								key: filter,
								label: `${t(`filter_${filter}`)}（${countOf(filter)}）`,
								isChecked: filters.includes(filter),
								onSelect: () => toggle(filter),
							})),
						},
					]}
					trigger={
						<button type="button" className={chip(more.length > 0)}>
							{more.length > 0 ? more.map((filter) => t(`filter_${filter}`)).join("・") : t("moreFilters")}
							<ChevronDown aria-hidden className="size-4" />
						</button>
					}
				/>
				{(filters.length > 0 || text !== "") && (
					<button
						type="button"
						onClick={() => {
							onFilters([]);
							onText("");
						}}
						className={cx(CHIP, LINK_TEXT, "border-transparent font-semibold hover-fine:underline")}>
						{t("clearFilter")}
					</button>
				)}
			</div>
		</div>
	);
}
