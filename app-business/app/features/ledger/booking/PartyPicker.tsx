import { useState } from "react";
import { cx } from "../../../lib/cx";
import { useT } from "../../../lib/i18n";
import { CHOSEN, Stepper } from "../../../ui";
import { bookingMessages } from "./messages";

const QUICK = [1, 2, 3, 4, 5, 6, 7];

/** 人数。7 名までは 1 回押すだけ。8 名からは増減の欄が出る。スマートフォンは 2 段にし、1 つの幅を 44px 以上にする */
export function PartyPicker({ value, onChange }: { value: number; onChange: (value: number) => void }) {
	const t = useT(bookingMessages);
	const [isMany, setIsMany] = useState(value > QUICK.length);
	const isStepper = isMany || value > QUICK.length;
	const cell = (isOn: boolean) =>
		cx(
			"relative -mr-px -mb-px min-h-tap border text-section",
			"max-md:first:rounded-tl-m max-md:nth-4:rounded-tr-m max-md:nth-5:rounded-bl-m max-md:last:rounded-br-m",
			"md:first:rounded-l-m md:last:rounded-r-m",
			isOn ? cx("z-1", CHOSEN) : "border-line-input bg-surface font-medium text-ink hover-fine:bg-surface-2",
		);
	return (
		<div className="flex flex-col gap-2">
			<div role="group" aria-label={t("partySize")} className="grid grid-cols-4 pr-px pb-px md:grid-cols-8">
				{QUICK.map((count) => (
					<button
						key={count}
						type="button"
						aria-label={t("people", { n: count })}
						aria-pressed={!isStepper && value === count}
						onClick={() => {
							setIsMany(false);
							onChange(count);
						}}
						className={cell(!isStepper && value === count)}>
						{count}
					</button>
				))}
				<button
					type="button"
					aria-label={t("peopleMore", { n: 8 })}
					aria-pressed={isStepper}
					onClick={() => {
						setIsMany(true);
						if (value < 8) onChange(8);
					}}
					className={cell(isStepper)}>
					8〜
				</button>
			</div>
			{isStepper && (
				<Stepper label={t("partySize")} value={value} onChange={onChange} min={1} max={99} unit={t("peopleCount")} />
			)}
		</div>
	);
}
