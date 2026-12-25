import { ToggleGroup } from "radix-ui";
import type { ReactNode } from "react";
import { cx } from "../lib/cx";
import type { Option } from "./Choice";

const chip = cx(
	"inline-flex min-h-tap items-center justify-center gap-1.5 rounded-m border border-line-input bg-surface px-3.5 text-body text-ink whitespace-nowrap",
	"hover-fine:bg-surface-2",
	// 選んだものは «濃い枠 + 太字 + 薄い地»。色の違いだけで見せない
	"data-[state=on]:border-2 data-[state=on]:border-link data-[state=on]:bg-link-tint data-[state=on]:px-[13px] data-[state=on]:font-bold",
	"disabled:border-line disabled:bg-surface-2 disabled:text-ink-disabled",
);

/** 一覧の絞り込み。入力欄やボタンと見分けられるように、枠を付けず灰の地にする。選択中だけ青にする */
const soft = cx(
	"inline-flex min-h-control-s items-center justify-center rounded-m bg-surface-2 px-3 text-data font-medium text-ink-2 whitespace-nowrap",
	"hover-fine:bg-line",
	"data-[state=on]:bg-link data-[state=on]:font-bold data-[state=on]:text-on-link",
	"disabled:text-ink-disabled",
);

/** 1 つだけ選ぶ（席の種類・時間帯など） */
export function ChipGroup<T extends string>({
	label,
	options,
	value,
	onChange,
	className,
	look = "field",
}: {
	label: string;
	options: readonly Option<T>[];
	value: T | null;
	onChange: (value: T) => void;
	className?: string;
	/** field = 入力の項目（枠つき）、filter = 一覧の絞り込み（枠なし） */
	look?: "field" | "filter";
}) {
	return (
		<ToggleGroup.Root
			type="single"
			aria-label={label}
			value={value ?? ""}
			// もう一度押しても外れない（何も選ばれていない状態を作らない）
			onValueChange={(next) => next !== "" && onChange(next as T)}
			className={cx("flex flex-wrap gap-2", className)}>
			{options.map((option) => (
				<ToggleGroup.Item
					key={option.value}
					value={option.value}
					disabled={option.disabledReason !== undefined}
					title={option.disabledReason}
					className={look === "filter" ? soft : chip}>
					{option.label}
				</ToggleGroup.Item>
			))}
		</ToggleGroup.Root>
	);
}

/** いくつでも選ぶ（アレルギー・タグ・絞り込み） */
export function ChipMultiGroup<T extends string>({
	label,
	options,
	value,
	onChange,
	className,
}: {
	label: string;
	options: readonly Option<T>[];
	value: readonly T[];
	onChange: (value: T[]) => void;
	className?: string;
}) {
	return (
		<ToggleGroup.Root
			type="multiple"
			aria-label={label}
			value={[...value]}
			onValueChange={(next) => onChange(next as T[])}
			className={cx("flex flex-wrap gap-2", className)}>
			{options.map((option) => (
				<ToggleGroup.Item key={option.value} value={option.value} className={chip}>
					{option.label}
				</ToggleGroup.Item>
			))}
		</ToggleGroup.Root>
	);
}

export type BadgeTone = "neutral" | "ok" | "info" | "warn" | "danger" | "brand";
const TONES: Record<BadgeTone, string> = {
	neutral: "bg-surface-2 text-ink-3",
	ok: "bg-ok-tint text-ok",
	info: "bg-info-tint text-info",
	warn: "bg-warn-tint text-warn",
	danger: "bg-danger-tint text-danger",
	brand: "bg-brand-tint text-on-brand-tint",
};
/** 状態の短い札。押せない。必ず文字で書く（色だけにしない） */
export function Badge({ tone = "neutral", children }: { tone?: BadgeTone; children: ReactNode }) {
	return (
		<span
			className={cx(
				"inline-flex min-h-[22px] shrink-0 items-center rounded-s px-2 text-sub font-medium whitespace-nowrap",
				TONES[tone],
			)}>
			{children}
		</span>
	);
}
