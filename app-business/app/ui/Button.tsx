import { useId, type ComponentProps, type ReactNode } from "react";
import { Link, type LinkProps } from "react-router";
import { cx } from "../lib/cx";

export type ButtonVariant = "primary" | "action" | "secondary" | "quiet" | "danger";
export type ButtonSize = "s" | "m" | "l";

/**
 * 主（primary）は 1 画面に 1 つ。ホームと台帳の «予約を登録する» と、その画面の確定の操作（保存・送信・公開）だけに使う。
 * 入力の画面を開くだけのボタン（«◯◯を追加する»）は secondary にし、開いた先の確定を primary にする。
 * action は、提案の面と、画面の中の補助の操作に使う。
 */
const VARIANTS: Record<ButtonVariant, string> = {
	primary: "bg-cta text-on-cta font-bold hover-fine:bg-cta-press active:bg-cta-press",
	action: "bg-link text-on-link font-bold hover-fine:bg-link-press active:bg-link-press",
	secondary:
		"bg-surface text-ink font-semibold border border-line-btn hover-fine:border-line-input hover-fine:bg-quiet active:bg-surface-2",
	quiet: "text-ink font-semibold hover-fine:bg-surface-2 active:bg-surface-2",
	danger: "bg-danger text-on-danger font-bold hover-fine:bg-danger-press active:bg-danger-press",
};
const SIZES: Record<ButtonSize, string> = {
	s: "min-h-control-s px-2.5 text-sub",
	m: "min-h-tap px-3.5 text-button",
	l: "min-h-control-l px-5 text-section",
};
const BASE =
	"inline-flex items-center justify-center gap-2 rounded-m whitespace-nowrap select-none transition-colors duration-(--t-fast)";
/** 主ボタンの白文字は、地との明るさの比が 3.47。14px の太字より小さくしない */
const MAIN = "text-section!";
const DISABLED = "!bg-surface-2 !text-ink-3 !border-line !border";

type Shared = { variant?: ButtonVariant; size?: ButtonSize; isFullWidth?: boolean; icon?: ReactNode };

export type ButtonProps = Shared &
	Omit<ComponentProps<"button">, "disabled"> & {
		/**
		 * 押せない理由。書くと押せなくなり、理由がボタンの下に出る（読み上げもされる）。
		 * 理由を書けないなら、押せるままにして押したときに言う。
		 */
		disabledReason?: string | null;
		isBusy?: boolean;
		/** 理由を目に見える所に出さない（置く場所の無い帯の中だけ。読み上げには残る） */
		hideReason?: boolean;
	};

export function Button({
	variant = "secondary",
	size = "m",
	isFullWidth,
	icon,
	disabledReason,
	hideReason,
	isBusy,
	className,
	children,
	onClick,
	type = "button",
	...rest
}: ButtonProps) {
	const reasonId = useId();
	const isDisabled = Boolean(disabledReason) || isBusy;
	const button = (
		<button
			{...rest}
			type={type}
			data-cta={variant === "primary" || undefined}
			// disabled にすると、フォーカスが当たらず «なぜ押せないか» を読み上げで聞けない
			aria-disabled={isDisabled || undefined}
			aria-busy={isBusy || undefined}
			aria-describedby={disabledReason ? reasonId : rest["aria-describedby"]}
			onClick={(event) => {
				if (isDisabled) {
					event.preventDefault();
					return;
				}
				onClick?.(event);
			}}
			className={cx(
				BASE,
				VARIANTS[variant],
				SIZES[size],
				variant === "primary" && MAIN,
				isFullWidth && "w-full",
				disabledReason && DISABLED,
				isBusy && "opacity-70",
				className,
			)}>
			{icon}
			{children}
		</button>
	);
	if (!disabledReason) return button;
	const reason = (
		<span id={reasonId} className={hideReason ? "sr-only" : "text-sub text-ink-3"}>
			{disabledReason}
		</span>
	);
	// 理由を画面に出さないときは包まない。包むと、押せるようになったときにボタンの幅が変わる
	if (hideReason) {
		return (
			<>
				{button}
				{reason}
			</>
		);
	}
	return (
		<span className={cx("inline-flex flex-col gap-1", isFullWidth && "w-full")}>
			{button}
			{reason}
		</span>
	);
}

export function LinkButton({
	variant = "secondary",
	size = "m",
	isFullWidth,
	icon,
	className,
	children,
	...rest
}: Shared & LinkProps) {
	return (
		<Link
			{...rest}
			data-cta={variant === "primary" || undefined}
			className={cx(
				BASE,
				VARIANTS[variant],
				SIZES[size],
				variant === "primary" && MAIN,
				isFullWidth && "w-full",
				"no-underline",
				className,
			)}>
			{icon}
			{children}
		</Link>
	);
}

/** 印だけのボタン。使ってよいのは «閉じる・検索・戻る» と、隣に同じ意味の文字がある所だけ */
export function IconButton({
	label,
	children,
	className,
	isBordered,
	...rest
}: ComponentProps<"button"> & { label: string; isBordered?: boolean }) {
	return (
		<button
			type="button"
			{...rest}
			aria-label={label}
			title={label}
			className={cx(
				"inline-flex size-tap shrink-0 items-center justify-center rounded-m text-ink-2",
				"hover-fine:bg-surface-2 active:bg-surface-2 disabled:text-ink-disabled disabled:hover-fine:bg-transparent",
				isBordered && "border border-line-btn bg-surface",
				className,
			)}>
			{children}
		</button>
	);
}
