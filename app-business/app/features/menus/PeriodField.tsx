import type { MenuItem } from "@shared/domain/menu";
import { useT } from "../../lib/i18n";
import { Checkbox, DateField } from "../../ui";
import { menuMessages } from "./messages";

type Period = Pick<MenuItem, "listedFrom" | "listedUntil">;

/** 掲載する期間。開始日と終了日は、必要な方だけを指定できる */
export function PeriodField({
	value,
	today,
	error,
	onChange,
}: {
	value: Period;
	/** 店舗の営業日 */
	today: string;
	error?: string | null;
	onChange: (value: Period) => void;
}) {
	const t = useT(menuMessages);
	const { listedFrom, listedUntil } = value;
	return (
		<div role="group" aria-label={t("period")} tabIndex={-1} data-invalid={Boolean(error)} className="outline-none">
			<Checkbox
				label={t("periodFrom")}
				checked={listedFrom !== null}
				onChange={(isOn) => onChange({ listedFrom: isOn ? today : null, listedUntil })}
			/>
			{listedFrom && (
				<div role="group" aria-label={t("periodFromDate")} className="pb-1 pl-9">
					<DateField
						value={listedFrom}
						today={today}
						onChange={(date) => onChange({ listedFrom: date, listedUntil })}
					/>
				</div>
			)}
			<Checkbox
				label={t("periodUntil")}
				checked={listedUntil !== null}
				onChange={(isOn) => onChange({ listedFrom, listedUntil: isOn ? (listedFrom ?? today) : null })}
			/>
			{listedUntil && (
				<div role="group" aria-label={t("periodUntilDate")} className="pb-1 pl-9">
					<DateField
						value={listedUntil}
						today={today}
						onChange={(date) => onChange({ listedFrom, listedUntil: date })}
					/>
				</div>
			)}
			{error && <p className="text-note font-semibold text-danger">{error}</p>}
			<p className="pt-1 text-note text-ink-3">{t("periodHint")}</p>
		</div>
	);
}
