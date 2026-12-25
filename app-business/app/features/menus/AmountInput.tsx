import { nfkc } from "@shared/domain/import/text";
import { useState, type ComponentProps } from "react";
import { InputWithUnit } from "../../ui";

const MAX_AMOUNT = 9_999_999;
const withCommas = (value: number | null) => (value === null ? "" : value.toLocaleString("ja-JP"));

/** 金額の欄。全角でもコンマ付きでも入力でき、欄を離れると 1,480 の形に整える */
export function AmountInput({
	value,
	onChange,
	unit,
	max = MAX_AMOUNT,
	...rest
}: Omit<ComponentProps<typeof InputWithUnit>, "value" | "onChange" | "max"> & {
	value: number | null;
	onChange: (value: number | null) => void;
	max?: number;
}) {
	const [draft, setDraft] = useState<string | null>(null);
	return (
		<InputWithUnit
			{...rest}
			unit={unit}
			inputMode="numeric"
			autoComplete="off"
			value={draft ?? withCommas(value)}
			onFocus={(event) => event.target.select()}
			onChange={(event) => {
				const digits = nfkc(event.target.value).replace(/\D/g, "").slice(0, 7);
				setDraft(digits);
				onChange(digits === "" ? null : Math.min(max, Number(digits)));
			}}
			onBlur={() => setDraft(null)}
		/>
	);
}
