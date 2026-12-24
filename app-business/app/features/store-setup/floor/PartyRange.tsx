import { useT } from "../../../lib/i18n";
import { Field, Stepper } from "../../../ui";
import { floorMessages } from "./messages";

/** 卓に案内できる人数。編集欄の幅では 1 行に収まらない機種があるため、最少と最多を別々の項目にする */
export function PartyRange({
	min,
	max,
	onMin,
	onMax,
	error,
}: {
	min: number;
	max: number;
	onMin: (value: number) => void;
	onMax: (value: number) => void;
	error?: string | null;
}) {
	const t = useT(floorMessages);
	return (
		<div className="flex flex-wrap gap-3">
			<Field label={t("minParty")}>
				<Stepper min={1} max={500} unit={t("people")} value={min} onChange={onMin} />
			</Field>
			<Field label={t("maxParty")} error={error}>
				<Stepper min={1} max={500} unit={t("people")} value={max} onChange={onMax} />
			</Field>
		</div>
	);
}
