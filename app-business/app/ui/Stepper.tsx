import { Minus, Plus } from "lucide-react";
import { cx } from "../lib/cx";
import { useT } from "../lib/i18n";
import { useFieldProps } from "./Field";
import { uiMessages } from "./messages";

/** 数の増減（人数・個数・分）。電話を受けながら片手で押す前提で、押す所を 44 以上に取る */
export function Stepper({
	label,
	value,
	onChange,
	min = 0,
	max = 999,
	step = 1,
	unit,
	className,
}: {
	/** 読み上げの名前。Field の中では省ける */
	label?: string;
	value: number;
	onChange: (value: number) => void;
	min?: number;
	max?: number;
	step?: number;
	unit?: string;
	className?: string;
}) {
	const t = useT(uiMessages);
	const field = useFieldProps();
	const clamp = (next: number) => Math.min(max, Math.max(min, next));
	const button =
		"flex size-tap shrink-0 items-center justify-center text-ink hover-fine:bg-surface-2 active:bg-surface-2 disabled:text-ink-disabled disabled:hover-fine:bg-transparent";
	return (
		<div
			role="group"
			aria-label={label}
			className={cx(
				"inline-flex h-[46px] w-fit items-stretch overflow-hidden rounded-m border border-line-input bg-surface",
				className,
			)}>
			<button
				type="button"
				className={button}
				aria-label={t("decrease")}
				disabled={value <= min}
				onClick={() => onChange(clamp(value - step))}>
				<Minus aria-hidden className="size-5" />
			</button>
			<div className="flex min-w-[72px] items-center justify-center gap-1 border-x border-line px-2">
				<input
					{...field}
					aria-label={label}
					inputMode="numeric"
					value={value}
					onChange={(event) => {
						const next = Number(event.target.value.replace(/\D/g, ""));
						onChange(clamp(next));
					}}
					onFocus={(event) => event.target.select()}
					className="w-9 bg-transparent text-right text-input font-bold text-ink outline-offset-0"
				/>
				{unit && <span className="text-body text-ink-3">{unit}</span>}
			</div>
			<button
				type="button"
				className={button}
				aria-label={t("increase")}
				disabled={value >= max}
				onClick={() => onChange(clamp(value + step))}>
				<Plus aria-hidden className="size-5" />
			</button>
		</div>
	);
}
