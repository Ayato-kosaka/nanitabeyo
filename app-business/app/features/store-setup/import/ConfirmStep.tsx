import { IMPORT_FIELDS, type SkipReason } from "@shared/domain/import";
import type { ImportAsk, ImportPreview, ImportTarget, PreviewImportInput } from "@shared/contracts/imports";
import { useState } from "react";
import { useT } from "../../../lib/i18n";
import { formatPhone } from "../../../lib/phone";
import { formatMinute } from "../../../lib/time";
import { Badge, Button, Checkbox, Notice, RadioList, Section } from "../../../ui";
import { FormError } from "../SettingsPage";
import { CountList } from "./CountList";
import { importMessages, skipMessages, VALUE_WORDS } from "./messages";

export type Choices = NonNullable<PreviewImportInput["choices"]>;
export type RestAnswer = NonNullable<PreviewImportInput["answerForRest"]> | null;
type Choice = Choices[number];
const keyOf = (choice: Choice | undefined): string | null =>
	choice === undefined
		? null
		: typeof choice === "string"
			? choice
			: "guestId" in choice
				? choice.guestId
				: `row-${choice.rowNo}`;

export function ConfirmStep({
	target,
	preview,
	error,
	isBusy,
	onAnswer,
	onRun,
}: {
	target: ImportTarget;
	preview: ImportPreview;
	error: string | null;
	isBusy: boolean;
	onAnswer: (choices: Choices, rest: RestAnswer) => void;
	onRun: () => void;
}) {
	const t = useT(importMessages);
	const skipText = useT(skipMessages);
	const [hasConsent, setHasConsent] = useState(false);
	const { summary } = preview;
	const changes = summary.create + summary.updated;
	const hasAllergies = preview.samples.some(({ fields }) => fields.some(({ field }) => field === "allergies"));
	return (
		<>
			<FormError text={error} />
			<Section title={t("planTitle")}>
				<CountList
					items={[
						{ label: t("planCreate"), count: summary.create },
						{ label: t("planUpdated"), count: summary.updated },
						{ label: t("planUnchanged"), count: summary.unchanged },
						{ label: t("planIntoRow"), count: summary.intoRow },
						{ label: t("planSkip"), count: summary.skip },
						...(summary.ask > 0 ? [{ label: t("planAsk"), count: summary.ask }] : []),
						{ label: t("planDataRows"), count: summary.dataRows, isTotal: true },
					]}
				/>
				{!summary.isBalanced && <Notice tone="danger">{t("unbalanced")}</Notice>}
				<div className="flex max-w-[60ch] flex-col gap-1 text-note text-ink-2 empty:hidden">
					{preview.newGuests > 0 && (
						<p>
							{t("planNewGuests")}: {t("countPeople", { count: preview.newGuests })}
						</p>
					)}
					{summary.keptFields > 0 && <p>{t("planKept", { count: summary.keptFields })}</p>}
					{preview.missing > 0 && <p>{t("planMissing", { count: preview.missing })}</p>}
					{target === "future_reservations" && <p>{t("futureNote")}</p>}
					{target === "menus" && <p>{t("menuNote")}</p>}
					{hasAllergies && target !== "menus" && <p>{t("allergyNote")}</p>}
				</div>
			</Section>
			{summary.skip > 0 && (
				<Section title={t("skipDetail")}>
					<CountList
						items={Object.entries(summary.skippedBy).map(([reason, count]) => ({
							label: skipText(reason as SkipReason),
							count: count ?? 0,
						}))}
					/>
				</Section>
			)}
			{preview.asks.length > 0 && <Asks key={preview.planKey} preview={preview} isBusy={isBusy} onAnswer={onAnswer} />}
			{preview.samples.length > 0 && <Samples target={target} samples={preview.samples} />}
			{summary.ask === 0 && (
				<Section>
					{changes === 0 ? (
						<Notice>{t("runNothing")}</Notice>
					) : (
						<div className="flex max-w-[36rem] flex-col items-start gap-3">
							<Checkbox
								label={t("consent")}
								description={t("consentHint")}
								checked={hasConsent}
								onChange={setHasConsent}
							/>
							<Button
								variant="primary"
								size="l"
								isBusy={isBusy}
								disabledReason={hasConsent ? null : t("consentNeeded")}
								onClick={onRun}>
								{t("run", { count: changes })}
							</Button>
						</div>
					)}
				</Section>
			)}
		</>
	);
}

function Asks({
	preview: { asks, summary },
	isBusy,
	onAnswer,
}: {
	preview: ImportPreview;
	isBusy: boolean;
	onAnswer: (choices: Choices, rest: RestAnswer) => void;
}) {
	const t = useT(importMessages);
	const [choices, setChoices] = useState<Choices>({});
	const [rest, setRest] = useState<RestAnswer>(null);
	const remaining = summary.ask - asks.length;
	const isAnswered = asks.every(({ rowNo }) => choices[rowNo] !== undefined) && (remaining <= 0 || rest !== null);
	const optionsOf = (ask: ImportAsk) => [
		...ask.candidates.map((candidate) => ({
			choice: ("guestId" in candidate ? { guestId: candidate.guestId } : { rowNo: candidate.rowNo }) as Choice,
			label:
				"guestId" in candidate
					? t("askSame", { name: candidate.name })
					: t("askSameRow", { no: candidate.rowNo, name: candidate.name }),
			description: [
				candidate.phoneE164 ? formatPhone(candidate.phoneE164) : null,
				candidate.lastVisitOn ? t("askLast", { date: candidate.lastVisitOn.replaceAll("-", "/") }) : null,
			]
				.filter(Boolean)
				.join("・"),
		})),
		{ choice: "separate" as const, label: t("askSeparate"), description: undefined },
		{ choice: "skip" as const, label: t("askSkip"), description: undefined },
	];
	return (
		<Section title={t("askTitle")} description={t("askBody")}>
			<ul className="flex max-w-[36rem] flex-col gap-6">
				{asks.map((ask) => {
					const options = optionsOf(ask);
					const label = t("askLabel", { name: ask.name, no: ask.rowNo });
					return (
						<li key={ask.rowNo} className="flex flex-col gap-2">
							<p className="break-words text-body font-semibold">{label}</p>
							{ask.phoneE164 && <p className="text-note text-ink-3">{formatPhone(ask.phoneE164)}</p>}
							<RadioList
								label={label}
								value={keyOf(choices[ask.rowNo])}
								onChange={(key) =>
									setChoices({
										...choices,
										[ask.rowNo]: options.find(({ choice }) => keyOf(choice) === key)!.choice,
									})
								}
								options={options.map(({ choice, label: text, description }) => ({
									value: keyOf(choice)!,
									label: text,
									description: description || undefined,
								}))}
							/>
						</li>
					);
				})}
				{remaining > 0 && (
					<li className="flex flex-col gap-2">
						<p className="text-body font-semibold">{t("askRest", { count: remaining })}</p>
						<RadioList
							label={t("askRest", { count: remaining })}
							value={rest}
							onChange={setRest}
							options={[
								{ value: "separate", label: t("askSeparate") },
								{ value: "skip", label: t("askSkip") },
							]}
						/>
					</li>
				)}
			</ul>
			<Button
				variant="primary"
				className="self-start"
				isBusy={isBusy}
				disabledReason={isAnswered ? null : t("askNeeded")}
				onClick={() => onAnswer(choices, rest)}>
				{t("askApply")}
			</Button>
		</Section>
	);
}

const MAX_FIELDS = 6;
function Samples({ target, samples }: { target: ImportTarget; samples: ImportPreview["samples"] }) {
	const t = useT(importMessages);
	return (
		<Section title={t("sampleTitle")}>
			<ul className="max-w-[48rem] divide-y divide-line border-y border-line">
				{samples.map((sample) => (
					<li key={sample.rowNo} className="flex flex-col gap-1 py-3">
						<p className="flex flex-wrap items-center gap-2 text-body font-semibold">
							<Badge tone={sample.type === "create" ? "ok" : "neutral"}>
								{sample.type === "create" ? t("sampleNew") : t("sampleUpdate")}
							</Badge>
							<span className="min-w-0 break-words">{sample.title || t("noName")}</span>
						</p>
						<dl className="flex flex-wrap gap-x-4 gap-y-0.5 text-note text-ink-2">
							{sample.fields
								.map(({ field, from, to }) => ({
									field,
									label: labelOf(target, field),
									from: sample.type === "update" ? valueText(field, from) : "",
									to: valueText(field, to),
								}))
								.filter(
									({ field, label, to, from }) => label !== null && !TITLES.has(field) && (to !== "" || from !== ""),
								)
								.slice(0, MAX_FIELDS)
								.map(({ field, label, from, to }) => (
									<div key={field} className="flex min-w-0 gap-1.5">
										<dt className="shrink-0 text-ink-3">{label}</dt>
										<dd className="min-w-0 break-words">
											{from && `${from} → `}
											{to || t("emptyValue")}
										</dd>
									</div>
								))}
						</dl>
					</li>
				))}
			</ul>
		</Section>
	);
}

/** 登録する内容の項目名と、ファイルの列の項目名の対応。ここに無い項目は見本に出さない */
const RECORD_FIELDS: Readonly<Record<string, string>> = {
	nameKana: "name_kana",
	phoneE164: "phone",
	guestPhoneE164: "phone",
	guestEmail: "email",
	isVip: "is_vip",
	isBlocked: "is_blocked",
	importedVisitCount: "visit_count",
	lastVisitOn: "last_visit_on",
	serviceDate: "date",
	startMinute: "time",
	partySize: "party",
	guestRequest: "guest_request",
	staffNote: "staff_note",
	servingSlots: "serving_slots",
	sectionName: "section",
	priceAmount: "price",
	isAlcohol: "is_alcohol",
};
/** 見出しに出している項目 */
const TITLES = new Set(["name", "guestName"]);
/** 0 は «書いていない» と同じ意味の項目 */
const EMPTY_WHEN_ZERO = new Set(["importedVisitCount"]);
function labelOf(target: ImportTarget, field: string): string | null {
	const id = RECORD_FIELDS[field] ?? field;
	return IMPORT_FIELDS[target].find((definition) => definition.id === id)?.label ?? null;
}
function valueText(field: string, value: unknown): string {
	if (value === null || value === undefined || value === false || (value === 0 && EMPTY_WHEN_ZERO.has(field)))
		return "";
	if (field === "startMinute") return formatMinute(Number(value));
	if (Array.isArray(value)) return value.every((item) => typeof item === "string") ? value.join("、") : "";
	if (typeof value === "object") return "";
	const text = String(value);
	if (field.endsWith("E164")) return formatPhone(text);
	return VALUE_WORDS[text] ?? text.replace(/^(\d{4})-(\d{2})-(\d{2})$/, "$1/$2/$3");
}
