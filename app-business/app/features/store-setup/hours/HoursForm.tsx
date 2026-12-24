import { useEffect, useMemo, useState } from "react";
import type { StoreHours, StoreHoursInput } from "@shared/contracts/stores";
import { findHoursIssues, formatSlot, receptionPeriodsOf, type WeekHours } from "@shared/domain/storeHours";
import { HOURS_PATTERNS, weekFromPattern } from "@shared/domain/storeSetup";
import { useT } from "../../../lib/i18n";
import { Button, Checkbox, Field, Notice, RadioList, SaveBar, Section, Select } from "../../../ui";
import { ConflictNotice } from "../ConflictNotice";
import { sourceMessages } from "../messages";
import { FormError } from "../SettingsPage";
import { useDraft } from "../useDraft";
import { useRevisedSave } from "../useRevisedSave";
import { DAY_NAMES, hoursMessages, patternMessages } from "./messages";
import { PeriodsEditor, periodProblem, toPeriodDraft, type PeriodDraft } from "./PeriodsEditor";
import { WeekEditor } from "./WeekEditor";
import { WeekPicture } from "./WeekPicture";

const LAST_ORDERS = [0, 15, 30, 45, 60, 90, 120];
const LAST_ENTRIES = [0, 30, 60, 90, 120, 150, 180];

/** 保存する形。時間帯は «同じにする» を外したときだけ送る */
export function toHoursInput(hours: StoreHours, periods: readonly PeriodDraft[]): StoreHoursInput {
	return {
		revision: hours.revision,
		week: hours.week.map((slots) => slots.map((slot) => ({ ...slot }))),
		lastOrderFoodMinutes: hours.lastOrderFoodMinutes,
		lastOrderDrinkMinutes: hours.lastOrderDrinkMinutes,
		holidayRule: hours.holidayRule,
		isReceptionSame: hours.isReceptionSame,
		lastEntryMinutesBefore: hours.lastEntryMinutesBefore,
		periods: hours.isReceptionSame
			? undefined
			: periods.map(({ key: _key, startMinutes, ...period }) => ({ ...period, startMinutes: [...startMinutes] })),
	};
}

export const isEmptyWeek = (week: WeekHours) => week.every((slots) => slots.length === 0);

export function HoursForm({ storeId, saved }: { storeId: string; saved: StoreHours }) {
	const t = useT(hoursMessages);
	const pattern = useT(patternMessages);
	const source = useT(sourceMessages);
	const form = useDraft(saved);
	const { draft, set } = form;
	// 時間帯は «同じにする» を外した後に足し引きする。新しい行は id が無いので、画面の中の鍵で持つ
	const savedPeriods = useMemo(() => form.base.periods.map(toPeriodDraft), [form.base]);
	const [periods, setPeriods] = useState<PeriodDraft[]>(savedPeriods);
	// 保存が通ると id が付いて返る。画面の中の行を、その id のものへ差し替える
	useEffect(() => setPeriods(savedPeriods), [savedPeriods]);
	const isPeriodsDirty = !draft.isReceptionSame && JSON.stringify(periods) !== JSON.stringify(savedPeriods);
	const [hasTried, setHasTried] = useState(false);
	const writer = useRevisedSave<StoreHours>(storeId, "/hours", form, saved, (value) => toHoursInput(value, periods));

	const issueCount =
		findHoursIssues(draft.week).length +
		(draft.isReceptionSame ? 0 : periods.filter((period) => periodProblem(period)).length);
	const isMissingPeriod = !draft.isReceptionSame && periods.length === 0;
	const save = async () => {
		setHasTried(true);
		if (issueCount > 0 || isMissingPeriod) return;
		if (await writer.save()) setHasTried(false);
	};
	const discard = () => {
		form.accept(saved);
		setPeriods(saved.periods.map(toPeriodDraft));
		setHasTried(false);
		writer.clearError();
	};
	const lastOrders = (value: number | null) => [
		{ value: "", label: t("lastOrderNone") },
		...[...new Set([...LAST_ORDERS, ...(value === null ? [] : [value])])]
			.sort((a, b) => a - b)
			.map((n) => ({ value: String(n), label: n === 0 ? t("lastOrderAtClose") : t("lastOrderBefore", { n }) })),
	];
	const lastEntries = [...new Set([...LAST_ENTRIES, draft.lastEntryMinutesBefore])].sort((a, b) => a - b);

	return (
		<>
			{writer.isConflict && <ConflictNotice onTakeTheirs={discard} onKeepMine={writer.keepMine} />}
			<FormError text={writer.errorText} />
			<div className="grid gap-x-10 lg:grid-cols-[minmax(0,1fr)_minmax(320px,400px)]">
				<div>
					{draft.source !== "owner" && draft.source !== "none" && !isEmptyWeek(saved.week) && (
						<div className="pb-5">
							<Notice>{t("source", { source: source(draft.source) })}</Notice>
						</div>
					)}
					<Section title={t("week")}>
						{isEmptyWeek(draft.week) && (
							<div className="flex flex-col gap-2">
								<p className="text-body text-ink-2">{t("noHours")}</p>
								<div className="flex flex-wrap gap-2">
									{HOURS_PATTERNS.map((key) => (
										<Button key={key} onClick={() => set({ week: weekFromPattern(key, []) })}>
											{pattern(key)}
										</Button>
									))}
								</div>
							</div>
						)}
						<WeekEditor week={draft.week} onChange={(week) => set({ week })} />
					</Section>
					<Section title={t("lastOrder")}>
						<div className="grid grid-cols-2 gap-3">
							<Field label={t("lastOrderFood")}>
								<Select
									options={lastOrders(draft.lastOrderFoodMinutes)}
									value={draft.lastOrderFoodMinutes === null ? "" : String(draft.lastOrderFoodMinutes)}
									onChange={(value) => set({ lastOrderFoodMinutes: value === "" ? null : Number(value) })}
								/>
							</Field>
							<Field label={t("lastOrderDrink")}>
								<Select
									options={lastOrders(draft.lastOrderDrinkMinutes)}
									value={draft.lastOrderDrinkMinutes === null ? "" : String(draft.lastOrderDrinkMinutes)}
									onChange={(value) => set({ lastOrderDrinkMinutes: value === "" ? null : Number(value) })}
								/>
							</Field>
						</div>
					</Section>
					<Section title={t("holiday")}>
						<RadioList
							label={t("holiday")}
							value={draft.holidayRule}
							onChange={(holidayRule) => set({ holidayRule })}
							options={[
								{ value: "as_weekday", label: t("asWeekday"), description: t("asWeekdayHint") },
								{ value: "as_sunday", label: t("asSunday") },
								{ value: "closed", label: t("holidayClosed") },
							]}
						/>
					</Section>
					<Section title={t("reception")}>
						<Checkbox
							label={t("isSame")}
							description={t("isSameHint")}
							checked={draft.isReceptionSame}
							onChange={(isReceptionSame) => {
								// 外したときは、いま受けている時間から始める（空の画面から打ち直させない）
								if (!isReceptionSame && periods.length === 0) {
									setPeriods(
										receptionPeriodsOf(draft.week, draft.lastEntryMinutesBefore).map((period) => ({
											...period,
											id: null,
											key: crypto.randomUUID(),
											isWebOpen: true,
											startMinutes: [],
										})),
									);
								}
								set({ isReceptionSame });
							}}
						/>
						{draft.isReceptionSame ? (
							<Field label={t("lastEntry")} className="max-w-72">
								<Select
									options={lastEntries.map((n) => ({
										value: String(n),
										label: n === 0 ? t("lastEntryAtClose") : t("lastEntryBefore", { n }),
									}))}
									value={String(draft.lastEntryMinutesBefore)}
									onChange={(value) => set({ lastEntryMinutesBefore: Number(value) })}
								/>
							</Field>
						) : (
							<>
								<PeriodsEditor periods={periods} hasTried={hasTried} onChange={setPeriods} />
								{hasTried && isMissingPeriod && (
									<p role="alert" className="text-note font-semibold text-danger">
										{t("needPeriod")}
									</p>
								)}
							</>
						)}
					</Section>
				</div>
				<div className="lg:sticky lg:top-16 lg:self-start">
					<Section title={t("picture")}>
						<WeekPicture week={draft.week} />
					</Section>
				</div>
			</div>
			<SaveBar
				isDirty={form.isDirty || isPeriodsDirty}
				isSaving={writer.isBusy}
				errorCount={hasTried ? issueCount + (isMissingPeriod ? 1 : 0) : 0}
				onSave={() => void save()}
				onDiscard={discard}
			/>
		</>
	);
}

/** «月〜木・日 17:00〜23:00» の形に畳んだ 1 週間。はじめての設定の確かめに出す */
export function weekSummary(week: WeekHours): { days: string; slots: string[] }[] {
	const groups = new Map<string, number[]>();
	for (const day of [1, 2, 3, 4, 5, 6, 0]) {
		const key = week[day]!.map(formatSlot).join("、");
		groups.set(key, [...(groups.get(key) ?? []), day]);
	}
	return [...groups].map(([, days]) => ({
		days: days.map((day) => DAY_NAMES[day]).join("・"),
		slots: week[days[0]!]!.map(formatSlot),
	}));
}
