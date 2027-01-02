import { Tabs as RadixTabs } from "radix-ui";
import { useEffect, useRef, type ReactNode } from "react";
import { Link, useLocation } from "react-router";
import { cx } from "../lib/cx";
import { SOFT, usePageFrame, useSurface } from "./surface";

/** 文字 + 2px の青い下線。塗りの丸い形にしない（主ボタンと取り違える） */
const tab =
	// 帯が横に流れるので、フォーカスの枠は内側に描く（外側だと上下が切れる）。
	// ::before が下線、::after が押せる範囲（隣のタブとの中間まで広げる。2 文字のタブも 44px を満たす）
	"focus-visible:-outline-offset-2 relative inline-flex min-h-tap shrink-0 items-center gap-1.5 text-data whitespace-nowrap before:absolute before:inset-x-0 before:bottom-0 before:h-0.5 after:absolute after:inset-y-0 after:-inset-x-4 max-md:after:-inset-x-2.5";
const on = "font-bold text-ink-strong before:bg-link";
const off = "text-ink-3 hover-fine:text-ink";
/** 文字と文字の間。下線の幅は文字にそろえるので、余白はタブの外に取る。右の余白は、最後のタブの押せる範囲の分（無いと帯が横に動き、先頭のタブが切れる） */
const strips = "flex gap-8 overflow-x-auto pr-4 max-md:gap-5 max-md:pr-2.5 [scrollbar-width:none]";

const chips = "flex flex-wrap gap-2";
const chip = cx(
	SOFT,
	"gap-1.5",
	"data-[state=active]:border-link data-[state=active]:bg-link-tint data-[state=active]:font-bold data-[state=active]:text-link",
	"aria-[current=page]:border-link aria-[current=page]:bg-link-tint aria-[current=page]:font-bold aria-[current=page]:text-link",
);

/**
 * 画面の題の下に区分のタブがあるとき、その下の切り替えは下線のタブにしない。
 * 同じ形のタブが 2 段に重なると、どちらが上の階層かを見分けられない。
 */
function useIsSecondLevel() {
	const frame = usePageFrame();
	return useSurface() === "page" && Boolean(frame?.tabs);
}

export type TabItem<T extends string = string> = { value: T; label: string; count?: number };

const Count = ({ value }: { value: number }) => (
	<span className="rounded-full bg-surface-2 px-1.5 text-sub font-semibold text-ink-3">{value}</span>
);

/** 選んでいるタブを、横に流れる帯の見える所へ出す。スマホで後ろのタブを直に開くと、どこにいるのか分からない */
function useShowSelected<E extends HTMLElement>(selected: string) {
	const strip = useRef<E>(null);
	useEffect(() => {
		const row = strip.current;
		const current = row?.querySelector('[data-state="active"], [aria-current="page"]');
		if (!row || !current) return;
		const [outer, inner] = [row.getBoundingClientRect(), current.getBoundingClientRect()];
		// scrollIntoView は縦にも動く。帯の中だけを動かす
		row.scrollLeft += inner.left + inner.width / 2 - (outer.left + outer.width / 2);
	}, [selected]);
	return strip;
}

/** 1 つの画面の中の切り替え */
export function Tabs<T extends string>({
	label,
	items,
	value,
	onChange,
	className,
	children,
}: {
	label: string;
	items: readonly TabItem<T>[];
	value: T;
	onChange: (value: T) => void;
	/** タブの帯に足す余白。面の端まで線を引くときに使う */
	className?: string;
	/** 選んでいるタブの中身 */
	children: ReactNode;
}) {
	const strip = useShowSelected<HTMLDivElement>(value);
	const isSecond = useIsSecondLevel();
	return (
		<RadixTabs.Root value={value} onValueChange={(next) => onChange(next as T)}>
			<RadixTabs.List
				ref={strip}
				aria-label={label}
				className={cx(isSecond ? chips : [strips, "border-b border-line"], className)}>
				{items.map((item) => (
					<RadixTabs.Trigger
						key={item.value}
						value={item.value}
						className={
							isSecond
								? chip
								: cx(
										tab,
										off,
										"data-[state=active]:font-bold data-[state=active]:text-ink-strong data-[state=active]:before:bg-link",
									)
						}>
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
	const strip = useShowSelected<HTMLElement>(pathname);
	const isSecond = useIsSecondLevel();
	const isOnPage = useSurface() === "page";
	return (
		<nav
			ref={strip}
			aria-label={label}
			className={cx(isSecond ? chips : [strips, isOnPage && "border-b border-line"], className)}>
			{items.map((item) => {
				// NavLink は «その下の道» も開いている扱いにするので、使わない
				const isActive = item.isActive ?? pathname === item.to;
				return (
					<Link
						key={item.to}
						to={item.to}
						aria-current={isActive ? "page" : undefined}
						className={isSecond ? chip : cx(tab, "h-full", isActive ? on : off)}>
						{item.label}
						{item.count !== undefined && <Count value={item.count} />}
					</Link>
				);
			})}
		</nav>
	);
}
