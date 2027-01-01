import { nfkc } from "@shared/domain/import/text";
import { useId, useRef, useState, type ComponentProps } from "react";
import { useT } from "../../lib/i18n";
import { InputWithUnit } from "../../ui";
import { menuMessages } from "./messages";
import { money } from "./text";
import { MAX_AMOUNT, wholeNumberOf, type AmountProblem } from "./wholeNumber";

const withCommas = (value: number | null) => (value === null ? "" : value.toLocaleString("ja-JP"));

/**
 * 金額の欄。全角でもコンマ付きでも入力でき、欄を離れると 1,480 の形に整える。
 *
 * 【設計】登録できない入力（小数・負の符号・上限を超える桁数）は、値を自動で変更しない。小数点を取り除くと 12.5 が 125 になり、
 * 切り捨てると、入力していない 12 を登録する。登録できる金額に修正するまで、入力した文字と理由を欄に示し、onChange には入力を始める前の値を渡す。
 * 保存の処理では、先に stopAtInvalidAmount（wholeNumber.ts）または onChange の isInvalid を確認し、保存しない
 */
export function AmountInput({
	value,
	onChange,
	unit,
	kind = "price",
	max = MAX_AMOUNT,
	className,
	"aria-describedby": describedBy,
	...rest
}: Omit<ComponentProps<typeof InputWithUnit>, "value" | "onChange" | "max"> & {
	value: number | null;
	/** isInvalid は、登録できない金額を入力したままの状態。value は、入力を始める前の値になる */
	onChange: (value: number | null, isInvalid: boolean) => void;
	/** 理由の文での呼び方。差額・予算・割引の額は amount、割合は rate とする */
	kind?: "price" | "amount" | "rate";
	max?: number;
}) {
	const t = useT(menuMessages);
	const noteId = useId();
	/** 入力を始める前の値 */
	const before = useRef(value);
	const [draft, setDraft] = useState<string | null>(null);
	const [problem, setProblem] = useState<AmountProblem | null>(null);
	return (
		<div className={className}>
			<InputWithUnit
				{...rest}
				unit={unit}
				inputMode="numeric"
				data-invalid-amount={problem !== null || undefined}
				autoComplete="off"
				aria-invalid={problem !== null || rest["aria-invalid"]}
				aria-describedby={problem ? noteId : describedBy}
				value={draft ?? withCommas(value)}
				onFocus={(event) => {
					before.current = value;
					event.target.select();
				}}
				onChange={(event) => {
					const entered = wholeNumberOf(nfkc(event.target.value), max);
					setDraft(entered.text);
					setProblem(entered.problem);
					onChange(entered.problem ? before.current : entered.value, entered.problem !== null);
				}}
				onBlur={() => !problem && setDraft(null)}
			/>
			{problem && (
				<p id={noteId} role="alert" className="pt-1 text-note font-semibold text-danger">
					{problem === "decimal"
						? t(`whole_${kind}`)
						: t(problem === "format" ? "amountFormat" : "amountTooLarge", {
								max: kind === "rate" ? `${max}%` : money(max),
							})}
				</p>
			)}
		</div>
	);
}
