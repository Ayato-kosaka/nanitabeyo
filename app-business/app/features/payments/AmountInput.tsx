import { useState } from "react";
import { useT } from "../../lib/i18n";
import { InputWithUnit } from "../../ui";
import { paymentMessages } from "./messages";
import { parseAmount, toAmountText } from "./money";

/** 金額の欄。打っている間は字のまま持ち、欄を出たときに «12,000» の形へそろえる */
export function AmountInput({
	value,
	onChange,
	currency,
	className = "max-w-48",
}: {
	value: number | null;
	onChange: (minor: number | null) => void;
	currency: string;
	className?: string;
}) {
	const t = useT(paymentMessages);
	const [text, setText] = useState<string | null>(null);
	return (
		<InputWithUnit
			unit={currency === "JPY" ? t("yen") : currency}
			inputMode={currency === "JPY" ? "numeric" : "decimal"}
			autoComplete="off"
			className={className}
			value={text ?? toAmountText(value, currency)}
			onChange={(event) => {
				setText(event.target.value);
				const minor = parseAmount(event.target.value, currency);
				if (minor !== undefined) onChange(minor);
			}}
			onBlur={() => setText(null)}
		/>
	);
}
