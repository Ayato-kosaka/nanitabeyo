import { useT } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { ChipGroup, Field, TimeField } from "../../ui";
import { menuMessages } from "./messages";

/** 時刻を指定して提供する料理（モーニング・深夜）。時刻は営業日の中の分で、翌 1 時は 25:00 */
export function ServeTimeField({
	from,
	until,
	onChange,
	error,
}: {
	from: number | null;
	until: number | null;
	onChange: (from: number | null, until: number | null) => void;
	error: string | null;
}) {
	const t = useT(menuMessages);
	const { store } = useStore();
	const [first, last] = [store.dayEndHour * 60, (store.dayEndHour + 24) * 60];
	const isLimited = from !== null || until !== null;
	return (
		<div className="flex flex-col gap-2">
			<span className="text-body font-semibold">{t("serveTime")}</span>
			<ChipGroup
				label={t("serveTime")}
				options={[
					{ value: "always", label: t("serveAlways") },
					{ value: "limited", label: t("serveOnly") },
				]}
				value={isLimited ? "limited" : "always"}
				onChange={(value) => (value === "always" ? onChange(null, null) : onChange(11 * 60, 14 * 60))}
			/>
			<p className="text-note text-ink-3">{t("serveTimeHint")}</p>
			{isLimited && (
				<div className="flex gap-3">
					<Field label={t("serveFrom")}>
						<TimeField value={from} from={first} to={last} step={30} onChange={(value) => onChange(value, until)} />
					</Field>
					<Field label={t("serveUntil")} error={error}>
						<TimeField value={until} from={first} to={last} step={30} onChange={(value) => onChange(from, value)} />
					</Field>
				</div>
			)}
		</div>
	);
}
