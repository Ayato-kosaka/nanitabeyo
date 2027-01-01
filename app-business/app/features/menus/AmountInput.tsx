import { nfkc } from "@shared/domain/import/text";
import { useId, useState, type ComponentProps } from "react";
import { useT } from "../../lib/i18n";
import { InputWithUnit } from "../../ui";
import { menuMessages } from "./messages";
import { wholeNumberOf } from "./wholeNumber";

const MAX_AMOUNT = 9_999_999;
const withCommas = (value: number | null) => (value === null ? "" : value.toLocaleString("ja-JP"));

/**
 * 金額の欄。全角でもコンマ付きでも入力でき、欄を離れると 1,480 の形に整える。
 *
 * 【設計】小数点を取り除くだけにすると、12.5 が 125 になる。小数点以下は登録せず、入力した文字を残したまま、欄の下に理由を示す。
 * 欄を離れると 12 に変わるため、data-rounded を付け、保存の前に店舗が確認できるようにする（料理の編集の画面）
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
	onChange: (value: number | null) => void;
	/** 小数を入力したときの文での呼び方。差額・予算・割引の額は amount、割合は rate とする */
	kind?: "price" | "amount" | "rate";
	max?: number;
}) {
	const t = useT(menuMessages);
	const noteId = useId();
	const [draft, setDraft] = useState<string | null>(null);
	const [hasDecimals, setHasDecimals] = useState(false);
	return (
		<div className={className}>
			<InputWithUnit
				{...rest}
				unit={unit}
				inputMode="numeric"
				data-rounded={hasDecimals || undefined}
				autoComplete="off"
				aria-describedby={hasDecimals ? noteId : describedBy}
				value={draft ?? withCommas(value)}
				onFocus={(event) => event.target.select()}
				onChange={(event) => {
					const entered = wholeNumberOf(nfkc(event.target.value));
					setDraft(entered.text);
					setHasDecimals(entered.hasDecimals);
					onChange(entered.value === null ? null : Math.min(max, entered.value));
				}}
				onBlur={() => setDraft(null)}
			/>
			{hasDecimals && (
				<p id={noteId} role="alert" className="pt-1 text-note font-semibold text-danger">
					{t(`whole_${kind}`)}
				</p>
			)}
		</div>
	);
}
