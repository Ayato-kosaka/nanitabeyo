import { Check, ChevronDown } from "lucide-react";
import { Checkbox as RadixCheckbox, RadioGroup as RadixRadio, Switch as RadixSwitch } from "radix-ui";
import { useId, type ComponentProps, type ReactNode } from "react";
import { cx } from "../lib/cx";
import { controlClass, useFieldProps } from "./Field";

export type Option<T extends string = string> = {
	value: T;
	label: string;
	description?: string;
	/** 選べない理由。書くと選べなくなる */
	disabledReason?: string;
};

/**
 * 選択。端末に付いている選び方（iPad なら下から出る一覧）をそのまま使う。
 * 自作の一覧より指で選びやすく、読み上げとキーボードも最初から効く。
 */
export function Select<T extends string>({
	options,
	value,
	onChange,
	placeholder,
	className,
	look = "field",
	...rest
}: Omit<ComponentProps<"select">, "value" | "onChange" | "children"> & {
	options: readonly Option<T>[];
	value: T | null;
	onChange: (value: T) => void;
	placeholder?: string;
	/** field = 入力の項目、filter = 一覧の条件（検索欄・条件のボタンと同じ薄い枠） */
	look?: "field" | "filter";
}) {
	return (
		<div className={cx("relative", className)}>
			<select
				{...rest}
				{...useFieldProps(rest)}
				value={value ?? ""}
				onChange={(event) => onChange(event.target.value as T)}
				className={cx(controlClass, "appearance-none pr-8", look === "filter" && "border-line-btn!")}>
				{(placeholder !== undefined || value === null) && (
					<option value="" disabled>
						{placeholder ?? ""}
					</option>
				)}
				{options.map((option) => (
					<option key={option.value} value={option.value} disabled={option.disabledReason !== undefined}>
						{option.disabledReason ? `${option.label}（${option.disabledReason}）` : option.label}
					</option>
				))}
			</select>
			<ChevronDown
				aria-hidden
				className="pointer-events-none absolute right-2.5 top-1/2 size-4 -translate-y-1/2 text-ink-3"
			/>
		</div>
	);
}

export function Checkbox({
	label,
	description,
	checked,
	onChange,
	disabled,
}: {
	label: ReactNode;
	description?: ReactNode;
	checked: boolean;
	onChange: (checked: boolean) => void;
	disabled?: boolean;
}) {
	const id = useId();
	return (
		<div className="flex min-h-tap items-start gap-3 py-2">
			<RadixCheckbox.Root
				id={id}
				checked={checked}
				disabled={disabled}
				onCheckedChange={(next) => onChange(next === true)}
				aria-describedby={description ? `${id}-d` : undefined}
				// 見た目は 24、指で押せる範囲は 44（inset は枠線の内側の 22 から数える）
				className={cx(
					"relative mt-0.5 flex size-(--mark) shrink-0 items-center justify-center rounded-s border border-line-input bg-surface",
					"after:absolute after:-inset-[11px] after:content-['']",
					"data-[state=checked]:border-pick data-[state=checked]:bg-pick disabled:bg-surface-3",
				)}>
				<RadixCheckbox.Indicator className="flex size-full items-center justify-center">
					<Check aria-hidden className="size-2/3 text-on-pick" strokeWidth={3} />
				</RadixCheckbox.Indicator>
			</RadixCheckbox.Root>
			<label htmlFor={id} className="flex flex-col pt-0.5">
				<span className="text-body text-ink">{label}</span>
				{description && (
					<span id={`${id}-d`} className="text-note text-ink-3">
						{description}
					</span>
				)}
			</label>
		</div>
	);
}

/** 押した瞬間に効く «入れる / 切る»。保存ボタンのある画面では Checkbox を使う */
export function Switch({
	label,
	description,
	checked,
	onChange,
	disabledReason,
}: {
	label: ReactNode;
	description?: ReactNode;
	checked: boolean;
	onChange: (checked: boolean) => void;
	disabledReason?: string | null;
}) {
	const id = useId();
	const note = disabledReason ?? description;
	return (
		<div className="flex min-h-tap items-center justify-between gap-4 py-2">
			<label htmlFor={id} className="flex flex-col">
				<span className="text-body font-semibold text-ink">{label}</span>
				{note && (
					<span id={`${id}-d`} className="text-note text-ink-3">
						{note}
					</span>
				)}
			</label>
			<RadixSwitch.Root
				id={id}
				checked={checked}
				disabled={Boolean(disabledReason)}
				onCheckedChange={onChange}
				aria-describedby={note ? `${id}-d` : undefined}
				className={cx(
					"relative h-7 w-12 shrink-0 rounded-full border border-line-input bg-surface-3 transition-colors duration-(--t-fast)",
					"after:absolute after:-inset-[9px] after:content-['']",
					"data-[state=checked]:border-pick data-[state=checked]:bg-pick disabled:opacity-50",
				)}>
				<RadixSwitch.Thumb className="block size-5 translate-x-[3px] rounded-full bg-surface shadow-e1 transition-transform duration-(--t-fast) data-[state=checked]:translate-x-[23px]" />
			</RadixSwitch.Root>
		</div>
	);
}

/** 2〜5 個から 1 つ。説明を読んで選ぶもの */
export function RadioList<T extends string>({
	label,
	options,
	value,
	onChange,
}: {
	label: string;
	options: readonly Option<T>[];
	value: T | null;
	onChange: (value: T) => void;
}) {
	const id = useId();
	return (
		<RadixRadio.Root
			aria-label={label}
			value={value ?? ""}
			onValueChange={(next) => onChange(next as T)}
			className="flex flex-col divide-y divide-line rounded-m border border-line-input bg-surface">
			{options.map((option) => (
				<label
					key={option.value}
					htmlFor={`${id}-${option.value}`}
					className={cx(
						"flex min-h-[52px] items-center gap-3 px-3 py-2.5",
						!option.disabledReason && "cursor-pointer",
					)}>
					<RadixRadio.Item
						id={`${id}-${option.value}`}
						value={option.value}
						disabled={Boolean(option.disabledReason)}
						className="flex size-(--mark) shrink-0 items-center justify-center rounded-full border border-line-input bg-surface data-[state=checked]:border-2 data-[state=checked]:border-pick disabled:bg-surface-3">
						<RadixRadio.Indicator className="size-1/2 rounded-full bg-pick" />
					</RadixRadio.Item>
					<span className="flex flex-col">
						<span className="text-body font-semibold text-ink">{option.label}</span>
						{(option.disabledReason ?? option.description) && (
							<span className="text-note text-ink-3">{option.disabledReason ?? option.description}</span>
						)}
					</span>
				</label>
			))}
		</RadixRadio.Root>
	);
}
