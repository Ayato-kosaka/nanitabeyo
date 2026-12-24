import { MAX_ANALYTICS_DAYS } from "@shared/contracts/analytics";
import { daysIn, spanBefore, type Span } from "@shared/domain/analytics";
import { addDays } from "@shared/domain/serviceDate";
import { useState } from "react";
import { useSearchParams } from "react-router";
import { useLocale, useT } from "../../lib/i18n";
import { formatDate } from "../../lib/time";
import { useToday } from "../../offline";
import { ChipGroup, DateField, Field } from "../../ui";
import { analyticsMessages } from "./messages";
import { PERIOD_PRESETS, presetOf, presetSpan, spanFrom, type PeriodPreset } from "./period";

/** 期間は URL に持つ。画面を行き来しても、リンクを渡しても、同じ期間で開く */
export function usePeriod() {
	const today = useToday();
	const [params, setParams] = useSearchParams();
	const span = spanFrom(params, today);
	const setSpan = ({ from, to }: Span) => setParams({ from, to }, { replace: true });
	return { today, span, setSpan };
}

export function PeriodBar({ today, span, setSpan }: ReturnType<typeof usePeriod>) {
	const t = useT(analyticsMessages);
	const locale = useLocale();
	const preset = presetOf(span, today);
	const [isCustom, setIsCustom] = useState(preset === null);
	const [draft, setDraft] = useState(span);
	const [isTooLong, setIsTooLong] = useState(false);
	const before = spanBefore(span);
	const change = (part: Partial<Span>) => {
		const next = { ...draft, ...part };
		// 開始日を終了日より後へ動かしたら、終了日もそろえる（«順番が違います» と断らない）
		if (next.from > next.to) Object.assign(next, part.from ? { to: next.from } : { from: next.to });
		setDraft(next);
		const isLong = daysIn(next) > MAX_ANALYTICS_DAYS;
		setIsTooLong(isLong);
		if (!isLong) setSpan(next);
	};
	const isFuture = (date: string) => date >= today;
	return (
		<div className="flex flex-col gap-3 pb-6">
			<ChipGroup
				label={t("period")}
				options={[...PERIOD_PRESETS, "custom" as const].map((value) => ({ value, label: t(value) }))}
				value={isCustom ? "custom" : preset}
				onChange={(value: PeriodPreset | "custom") => {
					setIsCustom(value === "custom");
					setIsTooLong(false);
					if (value === "custom") return setDraft(span);
					setSpan(presetSpan(value, today));
				}}
			/>
			{isCustom && (
				<div className="flex flex-wrap gap-x-6 gap-y-3">
					<Field label={t("from")}>
						<DateField
							value={draft.from}
							today={addDays(today, -1)}
							isDisabled={isFuture}
							onChange={(from) => !isFuture(from) && change({ from })}
						/>
					</Field>
					<Field label={t("to")} error={isTooLong ? t("tooLong") : null}>
						<DateField
							value={draft.to}
							today={addDays(today, -1)}
							isDisabled={isFuture}
							onChange={(to) => !isFuture(to) && change({ to })}
						/>
					</Field>
				</div>
			)}
			<p className="text-note text-ink-3">
				<strong className="font-semibold text-ink">
					{t("range", { from: formatDate(span.from, locale), to: formatDate(span.to, locale) })}
				</strong>
				<br />
				{t("periodNote", { from: formatDate(before.from, locale), to: formatDate(before.to, locale) })}
			</p>
		</div>
	);
}
