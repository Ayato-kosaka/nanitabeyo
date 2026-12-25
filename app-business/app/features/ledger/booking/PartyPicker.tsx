import { useState } from "react";
import { cx } from "../../../lib/cx";
import { useT } from "../../../lib/i18n";
import { Stepper } from "../../../ui";
import { bookingMessages } from "./messages";

const QUICK = [1, 2, 3, 4, 5, 6, 7];

/** 人数。7 名までは 1 回押すだけ。8 名からは増減の欄が出る */
export function PartyPicker({ value, onChange }: { value: number; onChange: (value: number) => void }) {
	const t = useT(bookingMessages);
	const [isMany, setIsMany] = useState(value > QUICK.length);
	const isStepper = isMany || value > QUICK.length;
	const cell = (isOn: boolean) =>
		cx(
			"min-h-tap border-l border-line-input text-section font-bold first:border-l-0",
			// 橙は «予約を入れる» だけに使う。選んだ印まで橙にすると、次に押す所が分からなくなる
			isOn ? "bg-pick text-on-pick" : "bg-surface text-ink hover-fine:bg-surface-2",
		);
	return (
		<div className="flex flex-col gap-2">
			<div
				role="group"
				aria-label={t("partySize")}
				className="grid grid-cols-8 overflow-hidden rounded-m border border-line-input">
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
