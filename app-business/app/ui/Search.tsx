import { Search as SearchIcon, X } from "lucide-react";
import { Popover } from "radix-ui";
import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { cx } from "../lib/cx";
import { useT } from "../lib/i18n";
import { controlClass, useFieldProps } from "./Field";
import { uiMessages } from "./messages";

/** 打つのが止まってから値を返す（1 文字ごとに問い合わせない） */
export function useDebounced<T>(value: T, delayMs = 200): T {
	const [settled, setSettled] = useState(value);
	useEffect(() => {
		const timer = setTimeout(() => setSettled(value), delayMs);
		return () => clearTimeout(timer);
	}, [value, delayMs]);
	return settled;
}

/** 検索の欄。Enter を待たず、打つたびに絞り込む一覧の上に置く */
export function SearchField({
	label,
	value,
	onChange,
	placeholder,
	className,
}: {
	label: string;
	value: string;
	onChange: (value: string) => void;
	placeholder?: string;
	className?: string;
}) {
	const t = useT(uiMessages);
	return (
		<div role="search" className={cx("relative", className)}>
			<SearchIcon
				aria-hidden
				className="pointer-events-none absolute top-0 left-3 h-tap w-4 text-ink-3"
				strokeWidth={1.75}
			/>
			<input
				type="text"
				inputMode="search"
				enterKeyHint="search"
				autoComplete="off"
				aria-label={label}
				placeholder={placeholder ?? label}
				value={value}
				onChange={(event) => onChange(event.target.value)}
				onKeyDown={(event) => event.key === "Escape" && onChange("")}
				className={cx(controlClass, "border-line-btn! pr-11 pl-9")}
			/>
			{value !== "" && (
				<button
					type="button"
					aria-label={t("clear")}
					onClick={() => onChange("")}
					className="absolute top-0 right-0 flex size-tap items-center justify-center text-ink-3">
					<X aria-hidden className="size-4" />
				</button>
			)}
		</div>
	);
}

export type ComboboxItem = { value: string; label: string; description?: ReactNode };

/**
 * 打つと候補が出て、選ぶ欄（客・料理・コース・店）。候補を探すのは使う側で、ここは見せて選ばせるだけ。
 * 一覧に無いものを新しく作れる欄では createLabel を渡す。
 */
export function Combobox({
	label,
	text,
	onTextChange,
	items,
	onSelect,
	isLoading,
	createLabel,
	onCreate,
	placeholder,
	inputMode,
	emptyText,
}: {
	/** 読み上げの名前。Field の中では省ける */
	label?: string;
	text: string;
	onTextChange: (text: string) => void;
	items: readonly ComboboxItem[];
	onSelect: (item: ComboboxItem) => void;
	isLoading?: boolean;
	createLabel?: string;
	onCreate?: () => void;
	placeholder?: string;
	inputMode?: "text" | "tel" | "search";
	/** 候補が無いときの文。次に行うことを示す場合に渡す */
	emptyText?: string;
}) {
	const t = useT(uiMessages);
	const field = useFieldProps();
	const listId = useId();
	const inputRef = useRef<HTMLInputElement>(null);
	const [isOpen, setIsOpen] = useState(false);
	const [active, setActive] = useState(-1);
	const rowCount = items.length + (createLabel ? 1 : 0);
	const isListOpen = isOpen && text.trim() !== "" && !isLoading;

	const choose = (index: number) => {
		const item = items[index];
		if (item) onSelect(item);
		else if (createLabel) onCreate?.();
		setIsOpen(false);
		setActive(-1);
	};
	const onKeyDown = (event: KeyboardEvent) => {
		if (event.nativeEvent.isComposing) return; // 日本語の変換を確定する Enter で選ばせない
		if (event.key === "ArrowDown" || event.key === "ArrowUp") {
			event.preventDefault();
			setIsOpen(true);
			if (rowCount > 0)
				setActive((active + (event.key === "ArrowDown" ? 1 : rowCount - (active < 0 ? 0 : 1))) % rowCount);
		} else if (event.key === "Enter" && isListOpen && active >= 0) {
			event.preventDefault();
			choose(active);
		} else if (event.key === "Escape") setIsOpen(false);
	};
	const option = (index: number) => ({
		id: `${listId}-${index}`,
		role: "option" as const,
		"aria-selected": index === active,
		// 押した瞬間に入力欄から外れて一覧が閉じるのを防ぐ
		onPointerDown: (event: React.PointerEvent) => event.preventDefault(),
		onClick: () => choose(index),
		className: cx(
			"flex min-h-tap cursor-pointer flex-col justify-center px-3 py-1.5",
			index === active ? "bg-surface-2" : "hover-fine:bg-surface-2",
		),
	});
	return (
		<Popover.Root open={isListOpen}>
			<Popover.Anchor asChild>
				<input
					ref={inputRef}
					{...field}
					type="text"
					role="combobox"
					inputMode={inputMode}
					autoComplete="off"
					aria-label={label}
					aria-autocomplete="list"
					aria-expanded={isListOpen}
					aria-controls={listId}
					aria-activedescendant={active >= 0 ? `${listId}-${active}` : undefined}
					placeholder={placeholder}
					value={text}
					onChange={(event) => {
						onTextChange(event.target.value);
						setIsOpen(true);
						setActive(-1);
					}}
					onKeyDown={onKeyDown}
					onBlur={() => setIsOpen(false)}
					className={controlClass}
				/>
			</Popover.Anchor>
			<Popover.Portal>
				<Popover.Content
					align="start"
					sideOffset={4}
					onOpenAutoFocus={(event) => event.preventDefault()}
					onCloseAutoFocus={(event) => event.preventDefault()}
					onInteractOutside={(event) => event.preventDefault()}
					className="z-50 w-(--radix-popover-trigger-width) min-w-60 rounded-m border border-line bg-surface shadow-e2">
					<div role="listbox" id={listId} aria-label={label} className="max-h-72 overflow-y-auto py-1">
						{items.map((item, index) => (
							<div key={item.value} {...option(index)}>
								<span className="text-body font-semibold">{item.label}</span>
								{item.description && <span className="text-note text-ink-3">{item.description}</span>}
							</div>
						))}
						{createLabel && (
							<div {...option(items.length)}>
								<span className="text-body font-semibold">{createLabel}</span>
							</div>
						)}
						{rowCount === 0 && <p className="px-3 py-3 text-body text-ink-3">{emptyText ?? t("noResults")}</p>}
					</div>
				</Popover.Content>
			</Popover.Portal>
		</Popover.Root>
	);
}
