import { ChevronDown } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";
import { cx } from "../lib/cx";
import { useT } from "../lib/i18n";
import { uiMessages } from "./messages";
import { FRAME } from "./surface";

/** 条件の行。左に条件、右端に «条件をクリア» と、その画面の操作 */
export function FilterBar({
	children,
	onClear,
	aside,
	className,
}: {
	children: ReactNode;
	/** 初期値から変えた条件があるときだけ渡す */
	onClear?: () => void;
	aside?: ReactNode;
	className?: string;
}) {
	const t = useT(uiMessages);
	return (
		<div
			className={cx(
				FRAME,
				"no-print flex min-h-[52px] flex-wrap items-center gap-2 px-3 py-1.5 pointer-coarse:py-2.5",
				className,
			)}>
			{children}
			{(onClear || aside) && (
				<div className="ml-auto flex flex-wrap items-center gap-2">
					{onClear && (
						<button type="button" onClick={onClear} className={cx(filterButton, "font-medium text-ink-2")}>
							{t("clearFilters")}
						</button>
					)}
					{aside}
				</div>
			)}
		</div>
	);
}

/** 条件の行に置くボタンの形。高さ 30px（指で押す端末は 44px） */
export const filterButton =
	"inline-flex min-h-control-s shrink-0 items-center gap-1.5 rounded-m border border-line-btn bg-surface px-2.5 text-data whitespace-nowrap text-ink-2 hover-fine:border-line-input hover-fine:bg-quiet disabled:cursor-default disabled:text-ink-disabled";

/** «項目名: 値» のボタン。押すと選択肢が出る（選択肢は、使う側がメニューで包む） */
export function FilterButton({
	label,
	value,
	isSet,
	className,
	...rest
}: ComponentProps<"button"> & {
	label?: string;
	value: ReactNode;
	/** 初期値から変えた条件。青い枠と地で示す */
	isSet?: boolean;
}) {
	return (
		<button type="button" {...rest} className={cx(filterButton, isSet && "border-link! bg-filter-on!", className)}>
			{label && <span className="text-ink-3">{label}:</span>}
			<span className="font-medium text-ink-2">{value}</span>
			<ChevronDown aria-hidden className="ml-0.5 size-3.5 text-ink-3" strokeWidth={1.75} />
		</button>
	);
}
