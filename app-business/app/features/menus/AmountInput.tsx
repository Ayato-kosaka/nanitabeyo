import { nfkc } from "@shared/domain/import/text";
import { useId, useRef, useState, type ComponentProps } from "react";
import { useT } from "../../lib/i18n";
import { InputWithUnit } from "../../ui";
import { menuMessages } from "./messages";
import { wholeNumberOf } from "./wholeNumber";

const MAX_AMOUNT = 9_999_999;
const withCommas = (value: number | null) => (value === null ? "" : value.toLocaleString("ja-JP"));

/**
 * 金額の欄。全角でもコンマ付きでも入力でき、欄を離れると 1,480 の形に整える。
 *
 * 【設計】小数点を取り除くだけにすると 12.5 が 125 になり、切り捨てると、入力していない 12 を登録する。どちらにもせず、
 * 1 円単位の金額に直すまで、入力した文字と理由を欄に示し、onChange には入力を始める前の値を渡す。
 * 保存の処理では、先に stopAtDecimals（wholeNumber.ts）または onChange の hasDecimals を確認し、保存しない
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
	/** hasDecimals は、小数を入力したままの状態。value は、入力を始める前の値になる */
	onChange: (value: number | null, hasDecimals: boolean) => void;
	/** 小数を入力したときの文での呼び方。差額・予算・割引の額は amount、割合は rate とする */
	kind?: "price" | "amount" | "rate";
	max?: number;
}) {
	const t = useT(menuMessages);
	const noteId = useId();
	/** 入力を始める前の値 */
	const before = useRef(value);
	const [draft, setDraft] = useState<string | null>(null);
	const [hasDecimals, setHasDecimals] = useState(false);
	return (
		<div className={className}>
			<InputWithUnit
				{...rest}
				unit={unit}
				inputMode="numeric"
				data-decimals={hasDecimals || undefined}
				autoComplete="off"
				aria-invalid={hasDecimals || rest["aria-invalid"]}
				aria-describedby={hasDecimals ? noteId : describedBy}
				value={draft ?? withCommas(value)}
				onFocus={(event) => {
					before.current = value;
					event.target.select();
				}}
				onChange={(event) => {
					const entered = wholeNumberOf(nfkc(event.target.value));
					setDraft(entered.text);
					setHasDecimals(entered.hasDecimals);
					const amount = entered.value === null ? null : Math.min(max, entered.value);
					onChange(entered.hasDecimals ? before.current : amount, entered.hasDecimals);
				}}
				onBlur={() => !hasDecimals && setDraft(null)}
			/>
			{hasDecimals && (
				<p id={noteId} role="alert" className="pt-1 text-note font-semibold text-danger">
					{t(`whole_${kind}`)}
				</p>
			)}
		</div>
	);
}
