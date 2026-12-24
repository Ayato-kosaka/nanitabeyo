import { useState } from "react";
import type { StoreHours } from "@shared/contracts/stores";
import { findHoursIssues } from "@shared/domain/storeHours";
import { HOURS_PATTERNS, weekFromPattern, type HoursPattern } from "@shared/domain/storeSetup";
import { useT } from "../../../lib/i18n";
import { Button, ChipGroup, ChipMultiGroup, Field, Notice } from "../../../ui";
import { useSettingsQuery } from "../api";
import { ConflictNotice } from "../ConflictNotice";
import { DAY_NAMES, DAY_ORDER, patternMessages } from "../hours/messages";
import { isEmptyWeek, toHoursInput } from "../hours/HoursForm";
import { toPeriodDraft } from "../hours/PeriodsEditor";
import { WeekEditor } from "../hours/WeekEditor";
import { FormError, Loaded } from "../SettingsPage";
import { useDraft } from "../useDraft";
import { useRevisedSave } from "../useRevisedSave";
import { wizardMessages } from "./messages";
import type { StepProps } from "./steps";

export function HoursStep(props: StepProps) {
	const hours = useSettingsQuery<StoreHours>(props.storeId, "/hours");
	return <Loaded query={hours}>{(data) => <Hours {...props} saved={data} />}</Loaded>;
}

function Hours({ storeId, onDone, saved }: StepProps & { saved: StoreHours }) {
	const t = useT(wizardMessages);
	const patternName = useT(patternMessages);
	const form = useDraft(saved);
	const { draft, set } = form;
	const writer = useRevisedSave<StoreHours>(storeId, "/hours", form, saved, (value) =>
		// 時間帯を自分で決めてある店では、その時間帯をそのまま送り返す（空で送ると消える）
		toHoursInput(value, value.periods.map(toPeriodDraft)),
	);
	const [pattern, setPattern] = useState<HoursPattern | null>(null);
	const closedDays = DAY_ORDER.filter((day) => draft.week[day]!.length === 0).map(String);
	const isEmpty = isEmptyWeek(draft.week);
	const choose = (next: HoursPattern) => {
		// 先に選んだ定休日は残す。まだ何も入っていないときは «全部休み» なので、定休日なしから始める
		set({ week: weekFromPattern(next, isEmpty ? [] : closedDays.map(Number)) });
		setPattern(next);
	};
	const setClosed = (days: string[]) => {
		const source = weekFromPattern(pattern ?? "night", []);
		const open = draft.week.find((slots) => slots.length > 0);
		set({
			week: draft.week.map((slots, day) =>
				days.includes(String(day))
					? []
					: slots.length > 0
						? slots
						: (open ?? source[day]!).map((slot) => ({ ...slot })),
			),
		});
	};
	const save = async () => {
		// 直す所は、その曜日のすぐ下に出ている
		if (findHoursIssues(draft.week).length > 0)
			return document.querySelector<HTMLElement>("[aria-invalid='true']")?.focus();
		if (await writer.save()) onDone();
	};
	return (
		<div className="flex flex-col gap-6">
			{writer.isConflict && <ConflictNotice onTakeTheirs={writer.takeTheirs} onKeepMine={writer.keepMine} />}
			<FormError text={writer.errorText} />
			{saved.source !== "owner" && !isEmptyWeek(saved.week) ? (
				<Notice>{t("hoursFound")}</Notice>
			) : (
				<p className="text-body text-ink-3">{t("hoursLead")}</p>
			)}
			<Field label={t("pattern")}>
				<ChipGroup
					label={t("pattern")}
					value={pattern}
					onChange={choose}
					options={HOURS_PATTERNS.map((key) => ({ value: key, label: patternName(key) }))}
				/>
			</Field>
			{!isEmpty && (
				<>
					<Field label={t("closedDays")}>
						<ChipMultiGroup
							label={t("closedDays")}
							value={closedDays}
							onChange={setClosed}
							options={DAY_ORDER.map((day) => ({ value: String(day), label: DAY_NAMES[day] }))}
						/>
					</Field>
					<WeekEditor week={draft.week} onChange={(week) => set({ week })} />
				</>
			)}
			<Button
				variant="primary"
				size="l"
				className="self-start"
				isBusy={writer.isBusy}
				disabledReason={isEmpty ? t("needHours") : null}
				onClick={() => void save()}>
				{t("saveHours")}
			</Button>
		</div>
	);
}
