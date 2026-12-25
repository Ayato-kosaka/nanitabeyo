import { Minus, Plus } from "lucide-react";
import { useState } from "react";
import { cx } from "../lib/cx";
import { useT } from "../lib/i18n";
import { useFieldProps } from "./Field";
import { uiMessages } from "./messages";

/** 数の増減（人数・個数・分）。電話を受けながら片手で押す前提で、指で押す端末では、押す所を 44 以上に取る */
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
	// 打っている途中の字。1 字ごとに範囲へ丸めると、15 以上の欄に «90» が打てない（9 → 15 → 150 になる）
	const [draft, setDraft] = useState<string | null>(null);
	const clamp = (next: number) => Math.min(max, Math.max(min, next));
	const button =
		"flex w-tap shrink-0 items-center justify-center text-ink hover-fine:bg-surface-2 active:bg-surface-2 disabled:text-ink-disabled disabled:hover-fine:bg-transparent";
	return (
		<div
			role="group"
			aria-label={label}
			className={cx(
				"inline-flex h-stepper w-fit items-stretch overflow-hidden rounded-m border border-line-input bg-surface",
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
			{/* 数字のまわりを押しても打てるように、枠ごとラベルにする */}
			<label className="flex min-w-[72px] cursor-text items-center justify-center gap-1 border-x border-line px-2">
				<input
					{...field}
					aria-label={label}
					inputMode="numeric"
					value={draft ?? value}
					onChange={(event) => {
						const text = event.target.value.normalize("NFKC").replace(/\D/g, "");
						const next = Number(text);
						const isInRange = text !== "" && next >= min && next <= max;
						setDraft(text);
						if (isInRange) onChange(next);
					}}
					onBlur={() => {
						if (draft) onChange(clamp(Number(draft)));
						setDraft(null);
					}}
					onFocus={(event) => event.target.select()}
					className="field-sizing-content w-9 min-w-4 bg-transparent text-center text-input font-bold text-ink outline-offset-0 supports-[field-sizing:content]:w-auto"
				/>
				{unit && <span className="text-body text-ink-3">{unit}</span>}
			</label>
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
