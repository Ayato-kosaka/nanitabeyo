import { useState } from "react";
import { BUSINESS_TYPES, RECEPTION_TEMPLATES, type BusinessType } from "@shared/domain/storeSetup";
import { useT } from "../../../lib/i18n";
import { Button, ChipGroup, Facts, Field, RadioList, Select, Stepper } from "../../../ui";
import { useStoreSend } from "../api";
import { beforeText, LEAD_MINUTES } from "../reception/before";
import { receptionMessages } from "../reception/messages";
import { FormError } from "../SettingsPage";
import { businessTypeNames, wizardMessages } from "./messages";
import type { StepProps } from "./steps";

/** 業態を選ぶと、よくある受け方がまとめて決まる。聞くのは、店ごとに違いやすい 3 つだけ */
export function ReceptionStep({ storeId, setup, onDone }: StepProps) {
	const t = useT(wizardMessages);
	const typeName = useT(businessTypeNames);
	const before = useT(receptionMessages);
	const { send, isBusy } = useStoreSend(storeId);
	const first = setup.businessType ?? "izakaya";
	const [type, setType] = useState<BusinessType>(first);
	const template = RECEPTION_TEMPLATES[type];
	const [mode, setMode] = useState(RECEPTION_TEMPLATES[first].webConfirmMode);
	const [maxParty, setMaxParty] = useState(RECEPTION_TEMPLATES[first].webMaxParty);
	const [lead, setLead] = useState(RECEPTION_TEMPLATES[first].webLeadMinutes);
	const [error, setError] = useState<string | null>(null);
	const choose = (next: BusinessType) => {
		const values = RECEPTION_TEMPLATES[next];
		setType(next);
		setMode(values.webConfirmMode);
		setMaxParty(values.webMaxParty);
		setLead(values.webLeadMinutes);
	};
	const save = async () => {
		setError(null);
		const result = await send("POST", "/setup/reception", {
			businessType: type,
			webConfirmMode: mode,
			webMaxParty: maxParty,
			webLeadMinutes: lead,
		});
		if (result.ok) onDone();
		else setError(result.error);
	};
	const stays =
		template.durations.length === 1
			? t("stayAll", { n: template.defaultDurationMinutes })
			: template.durations
					.map(({ minParty, maxParty: max, durationMinutes }) =>
						max === 99
							? t("stayRowOpen", { min: minParty, n: durationMinutes })
							: t("stayRow", { min: minParty, max, n: durationMinutes }),
					)
					.join("、");
	return (
		<div className="flex flex-col gap-6">
			<FormError text={error} />
			<p className="text-body text-ink-3">{t("receptionLead")}</p>
			<Field label={t("businessType")}>
				<ChipGroup
					label={t("businessType")}
					value={type}
					onChange={choose}
					options={BUSINESS_TYPES.map((key) => ({ value: key, label: typeName(key) }))}
				/>
			</Field>
			<Field label={t("confirm")}>
				<RadioList
					label={t("confirm")}
					value={mode}
					onChange={setMode}
					options={[
						{ value: "instant", label: t("instant"), description: t("instantHint") },
						{ value: "request", label: t("request"), description: t("requestHint") },
					]}
				/>
			</Field>
			<div className="flex flex-wrap gap-x-8 gap-y-5">
				<Field label={t("maxParty")}>
					<Stepper min={1} max={99} unit={t("maxPartyUnit")} value={maxParty} onChange={setMaxParty} />
				</Field>
				<Field label={t("lead")}>
					<Select
						className="w-44"
						value={String(lead)}
						onChange={(value) => setLead(Number(value))}
						options={LEAD_MINUTES.map((n) => ({ value: String(n), label: beforeText(n, before) }))}
					/>
				</Field>
			</div>
			<div className="flex flex-col gap-2 border-t border-line pt-5">
				<h3 className="text-body font-semibold">{t("result")}</h3>
				<Facts
					items={[
						{ label: t("stay"), value: stays },
						{
							label: t("turnover"),
							value: template.turnoverMinutes === 0 ? t("none") : t("minutes", { n: template.turnoverMinutes }),
						},
						{ label: t("changeUntil"), value: beforeText(template.webChangeDeadlineMinutes, before) },
						{ label: t("lastEntry"), value: t("lastEntryValue", { n: template.lastEntryMinutesBefore }) },
					]}
				/>
			</div>
			<Button variant="primary" size="l" className="self-start" isBusy={isBusy} onClick={() => void save()}>
				{t("saveReception")}
			</Button>
		</div>
	);
}
