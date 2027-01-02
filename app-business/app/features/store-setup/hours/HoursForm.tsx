import { useEffect, useMemo, useState } from "react";
import type { HoursImpactInput, ReservationImpact, StoreHours, StoreHoursInput } from "@shared/contracts/stores";
import { findHoursIssues, formatSlot, receptionPeriodsOf, type WeekHours } from "@shared/domain/storeHours";
import { HOURS_PATTERNS, weekFromPattern } from "@shared/domain/storeSetup";
import { useT } from "../../../lib/i18n";
import { Button, Checkbox, Dialog, Field, Notice, RadioList, SaveBar, Section, Select } from "../../../ui";
import { useStoreSend } from "../api";
import { ConflictNotice } from "../ConflictNotice";
import { AffectedReservations, ImpactList, ImpactSection } from "../impact/ImpactList";
import { impactTitles, slotMessages } from "../impact/messages";
import { hoursImpacts, type Impact } from "../impact/rules";
import { sourceMessages } from "../messages";
import { FormError } from "../SettingsPage";
import { useDraft } from "../useDraft";
import { usePreview } from "../usePreview";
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
	const impact = useT(impactTitles);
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
	const { send, isBusy: isChecking } = useStoreSend(storeId);
	const slotName = useT(slotMessages);
	const [confirming, setConfirming] = useState<{ outside: ReservationImpact; isSaved: boolean } | null>(null);
	const isTimeChanged =
		form.base.holidayRule !== draft.holidayRule || JSON.stringify(form.base.week) !== JSON.stringify(draft.week);
	const impactInput: HoursImpactInput | null =
		isTimeChanged && issueCount === 0
			? { week: draft.week.map((slots) => slots.map((slot) => ({ ...slot }))), holidayRule: draft.holidayRule }
			: null;
	const { preview } = usePreview<ReservationImpact>(storeId, "/hours/impact", impactInput);
	const impactsOf = (outside: ReservationImpact | null): Impact[] => [
		...hoursImpacts(form.base, draft, slotName),
		...(outside && outside.count > 0 ? [{ key: "outside" as const, params: { n: outside.count } }] : []),
	];
	const save = async () => {
		setHasTried(true);
		if (issueCount > 0 || isMissingPeriod) return;
		if (impactInput) {
			// 画面の表示は、入力の途中の答えのことがある。保存の直前に数え直す
			const result = await send<ReservationImpact>("POST", "/hours/impact", impactInput, { isReadOnly: true });
			const outside = result.ok ? result.data : null;
			if (outside && (outside.count > 0 || impactsOf(outside).some(({ key }) => key === "hidden"))) {
				return setConfirming({ outside, isSaved: false });
			}
		}
		if (await writer.save()) setHasTried(false);
	};
	const saveConfirmed = async () => {
		if (!confirming) return;
		const isSaved = await writer.save();
		if (isSaved) setHasTried(false);
		setConfirming(isSaved && confirming.outside.count > 0 ? { ...confirming, isSaved } : null);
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
			<div className="grid gap-x-4 gap-y-5 lg:grid-cols-[minmax(0,1fr)_minmax(320px,400px)]">
				<div className="flex min-w-0 flex-col gap-5">
					{draft.source !== "owner" && draft.source !== "none" && !isEmptyWeek(saved.week) && (
						<div>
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
							<div
								tabIndex={-1}
								data-invalid={hasTried && isMissingPeriod}
								className="flex flex-col gap-3 outline-none">
								<PeriodsEditor periods={periods} hasTried={hasTried} onChange={setPeriods} />
								{hasTried && isMissingPeriod && (
									<p role="alert" className="text-note font-semibold text-danger">
										{t("needPeriod")}
									</p>
								)}
							</div>
						)}
					</Section>
				</div>
				<div className="flex min-w-0 flex-col gap-5 lg:sticky lg:top-4 lg:self-start">
					{impactInput && <ImpactSection impacts={impactsOf(preview)} />}
					<Section title={t("picture")}>
						<WeekPicture week={draft.week} />
					</Section>
				</div>
			</div>
			<SaveBar
				isDirty={form.isDirty || isPeriodsDirty}
				isSaving={writer.isBusy || isChecking}
				errorCount={hasTried ? issueCount + (isMissingPeriod ? 1 : 0) : 0}
				onSave={() => void save()}
				onDiscard={discard}
			/>
			<Dialog
				isOpen={confirming !== null}
				onClose={() => setConfirming(null)}
				title={impact(confirming?.isSaved ? "reservations" : "confirmTitle")}
				footer={
					confirming?.isSaved ? (
						<Button variant="primary" onClick={() => setConfirming(null)}>
							{impact("close")}
						</Button>
					) : (
						<>
							<Button onClick={() => setConfirming(null)}>{impact("back")}</Button>
							<Button variant="primary" isBusy={writer.isBusy} onClick={() => void saveConfirmed()}>
								{impact("save")}
							</Button>
						</>
					)
				}>
				{confirming && (
					<div className="flex flex-col gap-4">
						{confirming.isSaved ? (
							<p className="text-body">{impact("contact")}</p>
						) : (
							<ImpactList impacts={impactsOf(confirming.outside)} />
						)}
						{confirming.outside.count > 0 && (
							<AffectedReservations
								impact={confirming.outside}
								label={impact("reservations")}
								timeZone={saved.timeZone}
								toOf={confirming.isSaved ? (id) => `/app/${storeId}/reservations/${id}` : undefined}
							/>
						)}
					</div>
				)}
			</Dialog>
		</>
	);
}

/** «月〜木・日 17:00〜23:00» の形に畳んだ 1 週間。初期設定の確かめに出す */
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
