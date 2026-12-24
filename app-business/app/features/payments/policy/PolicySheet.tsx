import type { PolicyInput, PolicyList, ReservationPolicy } from "@shared/contracts/payments";
import { POLICY_KINDS } from "@shared/domain/cancellationFee";
import { baseKindOf, cautionsOf, policyText, POLICY_TARGETS } from "@shared/domain/paymentPolicy";
import { useRef, useState, type ReactNode } from "react";
import { storePath } from "../../../lib/api";
import { useLocale, useT } from "../../../lib/i18n";
import { useStore } from "../../../lib/store";
import { weekdayNames } from "../../../lib/time";
import {
	Button,
	Checkbox,
	ChipGroup,
	ChipMultiGroup,
	ConfirmDialog,
	Field,
	Input,
	InputWithUnit,
	Notice,
	RadioList,
	Select,
	Sheet,
	showToast,
	Textarea,
} from "../../../ui";
import { AmountInput } from "../AmountInput";
import { usePaymentsSend } from "../api";
import { PolicyTextView } from "../PolicyTextView";
import {
	canChooseBase,
	FIELD_OF,
	problemsOf,
	toInput,
	usesAmount,
	usesAverage,
	type DraftField,
	type PolicyDraft,
} from "./draft";
import { policyMessages } from "./messages";
import { TierRows } from "./TierRows";
import { usePolicyWords } from "./usePolicyWords";

const AUTO_HOURS = [3, 6, 12, 24, 48, 72, 168];
const LANGUAGES = [
	{ value: "ja", label: "日本語" },
	{ value: "en", label: "English" },
] as const;

/** 欄 1 つでは収まらない «ひとまとまりの選択»。見出しと間違いの文を、Field と同じ見た目で付ける */
function Group({
	title,
	hint,
	error,
	children,
}: {
	title: string;
	hint?: string;
	error?: string | null;
	children: ReactNode;
}) {
	return (
		<div role="group" aria-label={title} className="flex flex-col gap-1.5">
			<p className="text-body font-semibold">{title}</p>
			{hint && <p className="text-note text-ink-3">{hint}</p>}
			{children}
			{error && (
				<p role="alert" className="text-note font-semibold text-danger">
					{error}
				</p>
			)}
		</div>
	);
}

/** 人数の欄。空は «決めない» */
function PartyInput({ value, onChange }: { value: number | null; onChange: (value: number | null) => void }) {
	const t = useT(policyMessages);
	return (
		<InputWithUnit
			unit={t("peopleUnit")}
			inputMode="numeric"
			className="w-32"
			value={value ?? ""}
			onChange={(event) => {
				const digits = event.target.value.normalize("NFKC").replace(/\D/g, "").slice(0, 3);
				onChange(Number(digits) || null);
			}}
		/>
	);
}

/** 決まり 1 つの編集。入れるそばから «お客様に見せる文» ができる */
export function PolicySheet({
	initial,
	saved,
	list,
	onClose,
}: {
	initial: PolicyDraft;
	saved: ReservationPolicy | null;
	list: PolicyList;
	onClose: () => void;
}) {
	const t = useT(policyMessages);
	const locale = useLocale();
	const { store } = useStore();
	const { send, isBusy } = usePaymentsSend();
	const { whenOf } = usePolicyWords(list);
	const [draft, setDraft] = useState(initial);
	const [hasTried, setHasTried] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [asking, setAsking] = useState<"stop" | "discard" | null>(null);
	const [language, setLanguage] = useState<"ja" | "en">("ja");
	const top = useRef<HTMLDivElement>(null);

	const set = (patch: Partial<PolicyDraft>) => setDraft((current) => ({ ...current, ...patch }));
	const setConditions = (patch: Partial<PolicyInput["conditions"]>) =>
		setDraft((current) => ({ ...current, conditions: { ...current.conditions, ...patch } }));
	const { kind, conditions } = draft;
	const input = toInput(draft);
	const problems = problemsOf(draft);
	const errorOf = (field: DraftField): string | null => {
		const found = hasTried ? problems.find((problem) => FIELD_OF[problem] === field) : undefined;
		return found ? t(`problem_${found}`) : null;
	};
	const hasFee = kind !== "none";
	const names = weekdayNames(locale);
	const isDirty = JSON.stringify(draft) !== JSON.stringify(initial);
	const text = policyText(
		{ policy: input, storeName: list.storeName, currency: list.currency, locale: language },
		baseKindOf(input, conditions.target),
	);

	const fail = (message: string | null) => {
		setError(message);
		if (message) top.current?.scrollIntoView({ block: "start" });
	};
	const publish = async () => {
		setHasTried(true);
		if (problems.length > 0) {
			// 欄の間違いは欄の下に出る。画面の外にあることが多いので、最初の 1 つまで動かす
			requestAnimationFrame(() =>
				top.current?.parentElement
					?.querySelector("[aria-invalid='true'], [role='alert']")
					?.scrollIntoView({ block: "center" }),
			);
			return;
		}
		const base = storePath(store.id, "/payment-policies");
		const result = saved
			? await send("POST", `${base}/${saved.policyKey}/versions`, { ...input, baseVersion: saved.version })
			: await send("POST", base, input);
		if (!result.ok) return fail(result.code === "EDITED_BY_OTHERS" ? t("conflict") : result.error);
		showToast({ message: t("published") });
		onClose();
	};
	const stop = async () => {
		const result = await send("DELETE", storePath(store.id, `/payment-policies/${saved!.policyKey}`));
		setAsking(null);
		if (!result.ok) return fail(result.error);
		showToast({ message: t("stopped") });
		onClose();
	};

	return (
		<Sheet
			isOpen
			onClose={() => (isDirty ? setAsking("discard") : onClose())}
			title={saved ? saved.name : t("sheetNew")}
			description={t("sheetNote")}
			footer={
				<Button variant="primary" isBusy={isBusy} onClick={() => void publish()}>
					{t("publish")}
				</Button>
			}>
			<div ref={top} className="flex flex-col gap-7">
				{error && (
					<div role="alert">
						<Notice tone="danger">{error}</Notice>
					</div>
				)}
				<Field label={t("name")} hint={t("nameHint")} error={errorOf("name")} isRequired>
					<Input maxLength={60} value={draft.name} onChange={(event) => set({ name: event.target.value })} />
				</Field>

				<Group title={t("where")}>
					<ChipGroup
						label={t("where")}
						value={conditions.target}
						onChange={(target) => setConditions({ target })}
						options={POLICY_TARGETS.map((value) => ({ value, label: t(`target_${value}`) }))}
					/>
				</Group>
				{conditions.target === "course" && (
					<Group title={t("courses")} hint={list.courses.length > 0 ? t("coursesHint") : t("coursesNone")}>
						<div className="flex max-h-60 flex-col overflow-y-auto">
							{list.courses.map((course) => (
								<Checkbox
									key={course.id}
									label={course.name}
									checked={conditions.courseIds.includes(course.id)}
									onChange={(isOn) =>
										setConditions({
											courseIds: isOn
												? [...conditions.courseIds, course.id]
												: conditions.courseIds.filter((id) => id !== course.id),
										})
									}
								/>
							))}
						</div>
					</Group>
				)}
				<Group title={t("partyRange")} hint={t("partyRangeHint")} error={errorOf("party")}>
					<div className="flex flex-wrap gap-4">
						<Field label={t("minParty")}>
							<PartyInput value={conditions.minParty} onChange={(minParty) => setConditions({ minParty })} />
						</Field>
						<Field label={t("maxParty")}>
							<PartyInput value={conditions.maxParty} onChange={(maxParty) => setConditions({ maxParty })} />
						</Field>
					</div>
				</Group>
				<Group title={t("days")} hint={t("daysHint")}>
					<ChipMultiGroup
						label={t("days")}
						value={conditions.daysOfWeek.map(String)}
						onChange={(days) => setConditions({ daysOfWeek: days.map(Number).sort((a, b) => a - b) })}
						options={[1, 2, 3, 4, 5, 6, 0].map((day) => ({ value: String(day), label: names[day]! }))}
					/>
				</Group>

				<Group title={t("kind")}>
					<RadioList
						label={t("kind")}
						value={kind}
						onChange={(next) => set({ kind: next })}
						options={["card_guarantee", "deposit", "prepay", "none"].map((value) => {
							const item = POLICY_KINDS.find((known) => known === value)!;
							return { value: item, label: t(`kind_${item}`), description: t(`hint_${item}`) };
						})}
					/>
				</Group>

				{hasFee && canChooseBase(draft) && (
					<Group title={t(kind === "prepay" ? "basePrepay" : "base")}>
						<ChipGroup
							label={t(kind === "prepay" ? "basePrepay" : "base")}
							value={draft.base}
							onChange={(base) => set({ base })}
							options={[
								{ value: "auto", label: t(conditions.target === "course" ? "base_course" : "base_average") },
								{ value: "amount", label: t("base_amount") },
							]}
						/>
					</Group>
				)}
				{usesAverage(draft) && (
					<Field
						label={t("average")}
						hint={t(conditions.target === "any" ? "averageAnyHint" : "averageHint")}
						error={errorOf("average")}
						isRequired>
						<AmountInput
							currency={list.currency}
							value={draft.averageSpendMinor}
							onChange={(averageSpendMinor) => set({ averageSpendMinor })}
						/>
					</Field>
				)}
				{usesAmount(draft) && (
					<div className="flex flex-col gap-3">
						<Field label={t("amount")} error={errorOf("amount")} isRequired>
							<AmountInput
								currency={list.currency}
								value={draft.amountMinor}
								onChange={(amountMinor) => set({ amountMinor })}
							/>
						</Field>
						<ChipGroup
							label={t("amountPer")}
							value={draft.amountPer}
							onChange={(amountPer) => set({ amountPer })}
							options={[
								{ value: "person", label: t("perPerson") },
								{ value: "party", label: t("perParty") },
							]}
						/>
					</div>
				)}

				{hasFee && (
					<>
						<Group title={t("fee")} hint={t("feeHint")} error={errorOf("tiers")}>
							<TierRows tiers={draft.tiers} noShowRateBp={draft.noShowRateBp} whenOf={whenOf} onChange={set} />
							{cautionsOf(input, conditions).map((caution) => (
								<Notice key={caution} tone="warn">
									{t(`caution_${caution}`)}
								</Notice>
							))}
						</Group>
						<Field
							label={t("basis")}
							hint={
								<>
									{t("basisHint")}
									<br />
									{t("basisExample")}
								</>
							}
							error={errorOf("basis")}
							isRequired={kind === "card_guarantee"}>
							<Textarea
								maxLength={500}
								value={draft.basisNote ?? ""}
								onChange={(event) => set({ basisNote: event.target.value })}
							/>
						</Field>
					</>
				)}
				{kind === "card_guarantee" && (
					<Group title={t("auto")}>
						<RadioList
							label={t("auto")}
							value={draft.autoChargeAfterHours === null ? "off" : "on"}
							onChange={(next) => set({ autoChargeAfterHours: next === "on" ? 24 : null })}
							options={[
								{ value: "off", label: t("autoOff"), description: t("autoOffHint") },
								{ value: "on", label: t("autoOn"), description: t("autoOnHint") },
							]}
						/>
						{draft.autoChargeAfterHours !== null && (
							<Field label={t("autoAfter")} className="max-w-52 pt-2">
								<Select
									value={String(draft.autoChargeAfterHours)}
									onChange={(hours) => set({ autoChargeAfterHours: Number(hours) })}
									options={[...new Set([...AUTO_HOURS, draft.autoChargeAfterHours])]
										.sort((a, b) => a - b)
										.map((n) => ({ value: String(n), label: t("autoHours", { n }) }))}
								/>
							</Field>
						)}
					</Group>
				)}

				<Group title={t("preview")} hint={t("previewHint")}>
					<div className="flex flex-col gap-3 pt-1">
						<ChipGroup label={t("previewLang")} value={language} onChange={setLanguage} options={LANGUAGES} />
						<div lang={language} className="rounded-m bg-surface-2 p-4">
							<PolicyTextView text={text} />
						</div>
					</div>
				</Group>
				{saved && (
					<Button className="self-start text-danger" onClick={() => setAsking("stop")}>
						{t("stop")}
					</Button>
				)}
			</div>
			<ConfirmDialog
				isOpen={asking === "stop"}
				onClose={() => setAsking(null)}
				onConfirm={() => void stop()}
				isBusy={isBusy}
				title={t("stopTitle", { name: saved?.name ?? "" })}
				body={t("stopBody")}
				confirmLabel={t("stopConfirm")}
			/>
			<ConfirmDialog
				isOpen={asking === "discard"}
				onClose={() => setAsking(null)}
				onConfirm={onClose}
				title={t("unsavedTitle")}
				body={t("unsavedBody")}
				confirmLabel={t("unsavedConfirm")}
			/>
		</Sheet>
	);
}
