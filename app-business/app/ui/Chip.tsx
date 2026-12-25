import { ToggleGroup } from "radix-ui";
import type { ReactNode } from "react";
import { cx } from "../lib/cx";
import type { Option } from "./Choice";
import { CHOSEN_ON, SOFT } from "./surface";

const chip = cx(
	"inline-flex min-h-tap items-center justify-center gap-1.5 rounded-m border border-line-input bg-surface px-3.5 text-body text-ink whitespace-nowrap",
	"hover-fine:bg-surface-2",
	CHOSEN_ON,
	"disabled:border-line disabled:bg-surface-2 disabled:text-ink-disabled",
);

const soft = cx(SOFT, CHOSEN_ON);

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
	/** field = 入力の項目、filter = 一覧の絞り込み（条件の行と同じ小さい形） */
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
