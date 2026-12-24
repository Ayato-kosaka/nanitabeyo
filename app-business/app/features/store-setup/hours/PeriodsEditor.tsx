import { Plus, X } from "lucide-react";
import type { ReceptionPeriodRow } from "@shared/contracts/stores";
import { formatClock } from "@shared/domain/storeHours";
import { useT } from "../../../lib/i18n";
import { Button, Checkbox, ChipMultiGroup, Field, IconButton, Input, Select } from "../../../ui";
import { DAY_NAMES, DAY_ORDER, hoursMessages } from "./messages";

/** 保存の前の時間帯。新しく足したものはまだ id を持たない（key は画面の中だけ） */
export type PeriodDraft = Omit<ReceptionPeriodRow, "id"> & { id: string | null; key: string };
export const toPeriodDraft = (period: ReceptionPeriodRow): PeriodDraft => ({ ...period, key: period.id });

const options = (from: number, to: number) =>
	Array.from({ length: Math.floor((to - from) / 15) + 1 }, (_, index) => from + index * 15).map((minute) => ({
		value: String(minute),
		label: formatClock(minute),
	}));
const CLOCKS = options(5 * 60, 29 * 60);
const days = DAY_ORDER.map((day) => ({ value: String(day), label: DAY_NAMES[day] }));

export type PeriodProblem = "needName" | "needDays" | "badOrder";
export function periodProblem(period: PeriodDraft): PeriodProblem | null {
	if (period.name.trim() === "") return "needName";
	if (period.daysOfWeek.length === 0) return "needDays";
	const isOrdered =
		period.startMinute < period.endMinute &&
		period.startMinute <= period.lastEntryMinute &&
		period.lastEntryMinute <= period.endMinute;
	return isOrdered ? null : "badOrder";
}

/** 営業時間と違う時間で予約を受ける店だけが触る。昼は席だけ・夜はコースだけ、など */
export function PeriodsEditor({
	periods,
	hasTried,
	onChange,
}: {
	periods: readonly PeriodDraft[];
	hasTried: boolean;
	onChange: (periods: PeriodDraft[]) => void;
}) {
	const t = useT(hoursMessages);
	const set = (key: string, patch: Partial<PeriodDraft>) =>
		onChange(periods.map((period) => (period.key === key ? { ...period, ...patch } : period)));
	const add = () =>
		onChange([
			...periods,
			{
				id: null,
				key: crypto.randomUUID(),
				name: periods.length === 0 ? t("newPeriod") : "",
				daysOfWeek: [0, 1, 2, 3, 4, 5, 6],
				startMinute: 17 * 60,
				endMinute: 23 * 60,
				lastEntryMinute: 21 * 60 + 30,
				isWebOpen: true,
				startMinutes: [],
			},
		]);
	return (
		<div className="flex flex-col gap-4">
			{periods.map((period) => {
				const problem = hasTried ? periodProblem(period) : null;
				return (
					<fieldset key={period.key} className="relative flex flex-col gap-3 rounded-m border border-line-strong p-3.5">
						<legend className="sr-only">{period.name}</legend>
						<div className="flex items-start justify-between gap-2">
							<Field
								label={t("periodName")}
								className="max-w-60 flex-1"
								error={problem === "needName" ? t(problem) : null}>
								<Input
									value={period.name}
									maxLength={50}
									onChange={(event) => set(period.key, { name: event.target.value })}
								/>
							</Field>
							<IconButton
								label={t("removePeriod", { name: period.name })}
								onClick={() => onChange(periods.filter((item) => item.key !== period.key))}>
								<X aria-hidden className="size-5" />
							</IconButton>
						</div>
						<Field label={t("periodDays")} error={problem === "needDays" ? t(problem) : null}>
							<ChipMultiGroup
								label={t("periodDays")}
								options={days}
								value={period.daysOfWeek.map(String)}
								onChange={(next) => set(period.key, { daysOfWeek: next.map(Number).sort((a, b) => a - b) })}
							/>
						</Field>
						<div className="grid grid-cols-3 gap-2 max-sm:grid-cols-1">
							<Field label={t("periodStart")}>
								<Select
									options={CLOCKS}
									value={String(period.startMinute)}
									onChange={(value) => set(period.key, { startMinute: Number(value) })}
								/>
							</Field>
							<Field label={t("periodLast")} error={problem === "badOrder" ? t(problem) : null}>
								<Select
									options={CLOCKS}
									value={String(period.lastEntryMinute)}
									onChange={(value) => set(period.key, { lastEntryMinute: Number(value) })}
								/>
							</Field>
							<Field label={t("periodEnd")}>
								<Select
									options={CLOCKS}
									value={String(period.endMinute)}
									onChange={(value) => set(period.key, { endMinute: Number(value) })}
								/>
							</Field>
						</div>
						<Checkbox
							label={t("periodWeb")}
							checked={period.isWebOpen}
							onChange={(isWebOpen) => set(period.key, { isWebOpen })}
						/>
					</fieldset>
				);
			})}
			<Button className="self-start" icon={<Plus aria-hidden className="size-4" />} onClick={add}>
				{t("addPeriod")}
			</Button>
		</div>
	);
}
