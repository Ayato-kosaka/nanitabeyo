import { Tabs as RadixTabs } from "radix-ui";
import type { ReactNode } from "react";
import { Link, useLocation } from "react-router";
import { cx } from "../lib/cx";

/** 文字 + 2px の下線。塗りの丸い形にしない（主ボタンと取り違える） */
const tab = "inline-flex min-h-tap shrink-0 items-center gap-1.5 border-b-2 px-3.5 text-body whitespace-nowrap";
const on = "border-ink font-bold text-ink";
const off = "border-transparent font-semibold text-ink-3 hover-fine:text-ink";

export type TabItem<T extends string = string> = { value: T; label: string; count?: number };

const Count = ({ value }: { value: number }) => (
	<span className="rounded-full bg-surface-3 px-1.5 text-sub font-bold text-ink-2">{value}</span>
);

/** 1 つの画面の中の切り替え */
export function Tabs<T extends string>({
	label,
	items,
	value,
	onChange,
	children,
}: {
	label: string;
	items: readonly TabItem<T>[];
	value: T;
	onChange: (value: T) => void;
	/** 選んでいるタブの中身 */
	children: ReactNode;
}) {
	return (
		<RadixTabs.Root value={value} onValueChange={(next) => onChange(next as T)}>
			<RadixTabs.List aria-label={label} className="flex overflow-x-auto border-b border-line">
				{items.map((item) => (
					<RadixTabs.Trigger
						key={item.value}
						value={item.value}
						className={cx(
							tab,
							off,
							"-mb-px data-[state=active]:border-ink data-[state=active]:font-bold data-[state=active]:text-ink",
						)}>
						{item.label}
						{item.count !== undefined && <Count value={item.count} />}
					</RadixTabs.Trigger>
				))}
			</RadixTabs.List>
			<RadixTabs.Content value={value} className="pt-4">
				{children}
			</RadixTabs.Content>
		</RadixTabs.Root>
	);
}

/** URL の違う画面の切り替え（戻るボタンで戻れる） */
export function LinkTabs({
	label,
	items,
	className,
}: {
	label: string;
	items: readonly { to: string; label: string; count?: number; isActive?: boolean }[];
	className?: string;
}) {
	const { pathname } = useLocation();
	return (
		<nav aria-label={label} className={cx("flex overflow-x-auto", className)}>
			{items.map((item) => {
				// NavLink は «その下の道» も開いている扱いにするので、使わない
				const isActive = item.isActive ?? pathname === item.to;
				return (
					<Link
						key={item.to}
						to={item.to}
						aria-current={isActive ? "page" : undefined}
						className={cx(tab, "h-full", isActive ? on : off)}>
						{item.label}
						{item.count !== undefined && <Count value={item.count} />}
					</Link>
				);
			})}
		</nav>
	);
}
