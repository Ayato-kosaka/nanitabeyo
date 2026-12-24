import { Copy, Plus, X } from "lucide-react";
import { useId } from "react";
import {
	findHoursIssues,
	formatClock,
	formatSlot,
	LATEST_CLOSE_MINUTE,
	MAX_SLOTS_PER_DAY,
	normalizeClose,
	type HoursSlot,
	type WeekHours,
} from "@shared/domain/storeHours";
import { cx } from "../../../lib/cx";
import { useT } from "../../../lib/i18n";
import { Button, IconButton, Menu, Select, showToast, Switch } from "../../../ui";
import { DAY_NAMES, DAY_ORDER, hoursMessages, problemMessages } from "./messages";

const STEP = 15;
const EVENING: HoursSlot = { openMinute: 17 * 60, closeMinute: 23 * 60 };
const LUNCH: HoursSlot = { openMinute: 11 * 60 + 30, closeMinute: 14 * 60 + 30 };

const clockOptions = (from: number, to: number, current: number) => {
	const minutes = Array.from({ length: Math.floor((to - from) / STEP) + 1 }, (_, index) => from + index * STEP);
	// 取り込んだ 22:50 のような時刻を、開いただけで別の時刻へ変えない
	if (!minutes.includes(current)) minutes.push(current);
	return minutes.sort((a, b) => a - b).map((minute) => ({ value: String(minute), label: formatClock(minute) }));
};

/** 足す 1 つの初めの値。昼があれば夜、夜があれば昼 */
function nextSlot(slots: readonly HoursSlot[]): HoursSlot {
	const isFree = (slot: HoursSlot) =>
		slots.every((other) => slot.closeMinute <= other.openMinute || other.closeMinute <= slot.openMinute);
	const last = Math.max(...slots.map((slot) => slot.closeMinute), 0);
	const later = { openMinute: Math.min(last + 60, 1425), closeMinute: Math.min(last + 180, LATEST_CLOSE_MINUTE) };
	return [EVENING, LUNCH].find(isFree) ?? later;
}

/** 曜日ごとの営業時間。1 日 3 つまで（昼・夜・深夜） */
export function WeekEditor({ week, onChange }: { week: WeekHours; onChange: (week: HoursSlot[][]) => void }) {
	const t = useT(hoursMessages);
	const problem = useT(problemMessages);
	const baseId = useId();
	const issues = findHoursIssues(week);
	const setDays = (days: readonly number[], slots: readonly HoursSlot[]) =>
		onChange(week.map((current, day) => (days.includes(day) ? slots : current).map((slot) => ({ ...slot }))));

	const copyFrom = (day: number, days: readonly number[], to: string) => {
		const before = week.map((slots) => slots.map((slot) => ({ ...slot })));
		setDays(days, week[day]!);
		showToast({ message: t("copied", { to }), action: { label: "元に戻す", onPress: () => onChange(before) } });
	};
	return (
		<ul className="divide-y divide-line border-y border-line">
			{DAY_ORDER.map((day) => {
				const slots = week[day]!;
				const name = `${DAY_NAMES[day]}曜`;
				const errors = issues.filter((issue) => issue.day === day);
				return (
					<li key={day} className="flex flex-col gap-2 py-2 sm:flex-row sm:items-start sm:gap-4">
						<div className="flex items-center justify-between gap-3 sm:w-44 sm:shrink-0">
							<div className="min-w-32 flex-1">
								<Switch
									label={name}
									description={slots.length === 0 ? t("closed") : undefined}
									checked={slots.length > 0}
									onChange={(isOpen) => setDays([day], isOpen ? [week.find((d) => d.length > 0)?.[0] ?? EVENING] : [])}
								/>
							</div>
							{slots.length > 0 && <CopyMenu day={day} name={name} onCopy={copyFrom} className="sm:hidden" />}
						</div>
						<div className="flex min-w-0 flex-1 flex-col gap-2">
							{slots.map((slot, index) => {
								const issue = errors.find((item) => item.slot === index);
								const errorId = `${baseId}-${day}-${index}`;
								const set = (patch: Partial<HoursSlot>) =>
									setDays(
										[day],
										slots.map((item, at) => {
											if (at !== index) return item;
											const next = { ...item, ...patch };
											return { ...next, closeMinute: normalizeClose(next.openMinute, next.closeMinute) };
										}),
									);
								const bad = issue ? { "aria-invalid": true, "aria-describedby": errorId } : {};
								return (
									<div key={index} className="flex flex-col gap-1">
										<div className="flex items-center gap-1.5">
											<Select
												{...bad}
												aria-label={t("start", { day: name, n: index + 1 })}
												className="w-32"
												options={clockOptions(5 * 60, 1425, slot.openMinute)}
												value={String(slot.openMinute)}
												onChange={(value) => set({ openMinute: Number(value) })}
											/>
											<span aria-hidden>{t("to")}</span>
											<Select
												{...bad}
												aria-label={t("end", { day: name, n: index + 1 })}
												className="w-32"
												options={clockOptions(
													slot.openMinute + STEP,
													Math.min(slot.openMinute + 1440, LATEST_CLOSE_MINUTE),
													slot.closeMinute,
												)}
												value={String(slot.closeMinute)}
												onChange={(value) => set({ closeMinute: Number(value) })}
											/>
											{slots.length > 1 && (
												<IconButton
													label={t("removeSlot", { day: name, slot: formatSlot(slot) })}
													onClick={() =>
														setDays(
															[day],
															slots.filter((_, at) => at !== index),
														)
													}>
													<X aria-hidden className="size-5" />
												</IconButton>
											)}
										</div>
										{issue && (
											<p id={errorId} className="text-note font-semibold text-danger">
												{problem(issue.problem)}
											</p>
										)}
									</div>
								);
							})}
							{slots.length > 0 && slots.length < MAX_SLOTS_PER_DAY && (
								<Button
									variant="quiet"
									className="-ml-3 self-start !px-3"
									icon={<Plus aria-hidden className="size-4" />}
									onClick={() =>
										setDays(
											[day],
											[...slots, nextSlot(slots)].sort((a, b) => a.openMinute - b.openMinute),
										)
									}>
									{t("addSlot")}
								</Button>
							)}
						</div>
						{slots.length > 0 && <CopyMenu day={day} name={name} onCopy={copyFrom} className="max-sm:hidden" />}
					</li>
				);
			})}
		</ul>
	);
}

function CopyMenu({
	day,
	name,
	onCopy,
	className,
}: {
	day: number;
	name: string;
	onCopy: (day: number, days: readonly number[], to: string) => void;
	className?: string;
}) {
	const t = useT(hoursMessages);
	const items = [
		{ key: "weekdays", label: t("copyWeekdays"), days: [1, 2, 3, 4, 5], to: "月〜金" },
		{ key: "weekend", label: t("copyWeekend"), days: [6, 0], to: "土・日" },
		{ key: "all", label: t("copyAll"), days: [0, 1, 2, 3, 4, 5, 6], to: "すべての曜日" },
	];
	return (
		<Menu
			label={t("copyMenu", { day: name })}
			align="end"
			trigger={
				<Button
					variant="quiet"
					aria-label={t("copyMenu", { day: name })}
					className={cx("shrink-0 !px-3", className)}
					icon={<Copy aria-hidden className="size-4" />}>
					{t("copyTo")}
				</Button>
			}
			groups={[
				{
					items: items.map((item) => ({
						key: item.key,
						label: item.label,
						onSelect: () => onCopy(day, item.days, item.to),
					})),
				},
			]}
		/>
	);
}
