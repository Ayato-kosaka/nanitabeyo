import { useMemo, useState } from "react";
import type { CalendarEntry, StoreCalendar } from "@shared/contracts/stores";
import type { HolidayRule } from "@shared/domain/availability";
import { addDays } from "@shared/domain/serviceDate";
import { useT } from "../../../lib/i18n";
import { useStore } from "../../../lib/store";
import { Badge, Button, LinkButton, List, Section, Select, showToast } from "../../../ui";
import { useStoreSend } from "../api";
import { FormError } from "../SettingsPage";
import { groupEntries, rangeText } from "./groups";
import { holidayMessages, kindMessages } from "./messages";
import { MonthTable } from "./MonthTable";
import { SpecialDaySheet } from "./SpecialDaySheet";

/** その月の 1 日から数えて n か月後の 1 日 */
export const monthAfter = (date: string, count: number) => {
	const [year, month] = date.split("-").map(Number);
	return new Date(Date.UTC(year!, month! - 1 + count, 1)).toISOString().slice(0, 10);
};
export const FIRST_MONTHS = 4;
export const MAX_MONTHS = 6;
export const rangeOf = (today: string, months: number) => ({
	from: monthAfter(today, 0),
	to: addDays(monthAfter(today, months), -1),
});

export function HolidaysView({
	calendar,
	months,
	onMore,
	openDate,
	onOpen,
}: {
	calendar: StoreCalendar;
	months: number;
	onMore: (() => void) | null;
	/** 開いている日。見出しの «休みを入れる» からも開く */
	openDate: string | null;
	onOpen: (date: string | null) => void;
}) {
	const t = useT(holidayMessages);
	const kindLabel = useT(kindMessages);
	const { store, can } = useStore();
	const { send } = useStoreSend(store.id);
	const [error, setError] = useState<string | null>(null);
	const { today } = calendar;
	const days = useMemo(() => new Map(calendar.days.map((day) => [day.date, day])), [calendar.days]);
	const entries = useMemo(() => {
		const map = new Map<string, CalendarEntry[]>();
		for (const entry of calendar.entries) {
			map.set(entry.serviceDate, [...(map.get(entry.serviceDate) ?? []), entry]);
		}
		return map;
	}, [calendar.entries]);
	const upcoming = groupEntries(calendar.entries.filter((entry) => entry.serviceDate >= today));

	const remove = async (rows: readonly CalendarEntry[]): Promise<boolean> => {
		setError(null);
		const result = await send("POST", "/special-days/remove", { ids: rows.map((row) => row.id) });
		if (!result.ok) setError(result.error);
		else showToast({ message: t("cancelled") });
		return result.ok;
	};
	const saveRule = async (holidayRule: HolidayRule) => {
		setError(null);
		const result = await send("PUT", "/special-days/holiday-rule", { holidayRule });
		if (!result.ok) setError(result.error);
		else showToast({ message: t("holidayRuleSaved") });
	};
	return (
		<>
			<FormError text={error} />
			<div className="grid items-start gap-x-4 gap-y-5 xl:grid-cols-[minmax(0,1fr)_340px]">
				<Section>
					<Legend />
					<div className="grid gap-x-8 gap-y-6 md:grid-cols-2">
						{Array.from({ length: months }, (_, index) => monthAfter(today, index)).map((month) => (
							<MonthTable key={month} month={month} today={today} days={days} entries={entries} onSelect={onOpen} />
						))}
					</div>
					{onMore && (
						<Button className="self-start" onClick={onMore}>
							{t("more")}
						</Button>
					)}
				</Section>
				<div className="flex min-w-0 flex-col gap-5">
					<Section title={t("upcoming")}>
						{upcoming.length === 0 ? (
							<p className="text-body text-ink-3">{t("upcomingEmpty")}</p>
						) : (
							<List label={t("upcoming")}>
								{upcoming.map((group) => (
									<li key={group.key} className="flex items-start justify-between gap-3 py-2.5">
										<div className="flex min-w-0 flex-col items-start gap-0.5">
											<span className="flex flex-wrap items-center gap-2 text-body font-semibold">
												{rangeText(group.dates)}
												<Badge>{kindLabel(group.kind)}</Badge>
											</span>
											{group.times.length > 0 && <span className="text-note">{group.times.join("、")}</span>}
											{group.publicNote && <span className="text-note text-ink-3">{group.publicNote}</span>}
											{group.note && <span className="text-note text-ink-3">{group.note}</span>}
										</div>
										<Button
											aria-label={t("cancelAll", { range: rangeText(group.dates) })}
											onClick={() => void remove(group.entries)}>
											{t("cancel")}
										</Button>
									</li>
								))}
							</List>
						)}
					</Section>
					{can("booking_settings:write") && (
						<Section title={t("holidayRule")}>
							<Select<HolidayRule>
								className="max-w-md"
								aria-label={t("holidayRule")}
								value={calendar.holidayRule}
								onChange={(rule) => void saveRule(rule)}
								options={[
									{ value: "as_weekday", label: t("asWeekday") },
									{ value: "as_sunday", label: t("asSunday") },
									{ value: "closed", label: t("holidayClosed") },
								]}
							/>
						</Section>
					)}
					<Section title={t("longClosure")} description={t("longClosureBody")}>
						<LinkButton className="self-start" to={`/app/${store.id}/page`}>
							{t("openPage")}
						</LinkButton>
					</Section>
				</div>
			</div>
			{openDate && (
				<SpecialDaySheet
					key={openDate}
					storeId={store.id}
					date={openDate}
					today={today}
					timeZone={store.timeZone}
					days={days}
					entries={entries.get(openDate) ?? []}
					canReadReservations={can("reservation:read")}
					onRemove={remove}
					onClose={() => onOpen(null)}
				/>
			)}
		</>
	);
}

function Legend() {
	const t = useT(holidayMessages);
	const items = [
		{ mark: t("markClosed"), text: t("legendClosed") },
		{ mark: t("markSpecial"), text: t("legendSpecial") },
		{ mark: t("markStop"), text: t("legendStop") },
		{ mark: t("groups", { n: 3 }), text: t("legendCount") },
	];
	return (
		<ul aria-label={t("legend")} className="flex flex-wrap gap-x-4 gap-y-1 text-note text-ink-3">
			{items.map((item) => (
				<li key={item.text}>
					<b className="font-semibold text-ink">{item.mark}</b> {item.text}
				</li>
			))}
		</ul>
	);
}
