import { useState } from "react";
import { Button, Stepper } from "../../ui";
import { useGuestT } from "./format";

/** 人数と、そのうちのお子さま。お子さまの欄は、いる人だけが開く */
export function PartyPicker({
	partySize,
	childCount,
	min,
	max,
	onChange,
	hasChildren = true,
}: {
	partySize: number;
	childCount: number;
	min: number;
	max: number;
	onChange: (next: { partySize: number; childCount: number }) => void;
	hasChildren?: boolean;
}) {
	const t = useGuestT();
	const [isOpen, setIsOpen] = useState(childCount > 0);
	const unit = t("people", { n: "" }).trim();
	return (
		<div className="flex flex-col gap-3">
			<div className="flex flex-wrap items-center gap-x-4 gap-y-2">
				<Stepper
					label={t("party")}
					value={partySize}
					min={min}
					max={max}
					unit={unit}
					onChange={(next) => onChange({ partySize: next, childCount: Math.min(childCount, next) })}
				/>
				{hasChildren && !isOpen && (
					<Button
						variant="quiet"
						className="-ml-2 text-ink-2 underline underline-offset-4"
						onClick={() => setIsOpen(true)}>
						{t("childrenAdd")}
					</Button>
				)}
			</div>
			{hasChildren && isOpen && (
				<div className="flex flex-wrap items-center gap-3">
					<span className="text-note text-ink-2">{t("children")}</span>
					<Stepper
						label={t("children")}
						value={childCount}
						min={0}
						max={partySize}
						unit={unit}
						onChange={(next) => onChange({ partySize, childCount: next })}
					/>
				</div>
			)}
			{partySize >= max && <p className="text-note text-ink-3">{t("partyMore", { n: max })}</p>}
		</div>
	);
}
