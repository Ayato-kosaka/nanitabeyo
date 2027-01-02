import { Plus, X } from "lucide-react";
import { useState } from "react";
import type { ReceptionInput, StoreReception } from "@shared/contracts/stores";
import { useT } from "../../../lib/i18n";
import { useStore } from "../../../lib/store";
import { formatTime } from "../../../lib/time";
import {
	Button,
	Checkbox,
	Field,
	FormStack,
	IconButton,
	LinkButton,
	Notice,
	RadioList,
	SaveBar,
	Section,
	Select,
	Sheet,
	Stepper,
	Switch,
	Textarea,
} from "../../../ui";
import { ConflictNotice } from "../ConflictNotice";
import { ImpactSection } from "../impact/ImpactList";
import { receptionImpacts } from "../impact/rules";
import { FormError } from "../SettingsPage";
import { useDraft } from "../useDraft";
import { useRevisedSave } from "../useRevisedSave";
import {
	beforeOpenText,
	beforeText,
	CHANGE_MINUTES,
	FREEZE_MINUTES,
	keepShort,
	LEAD_MINUTES,
	shortStaysOf,
	withCurrent,
} from "./before";
import { checkMessages, receptionMessages } from "./messages";
import { PreviewPanel } from "./PreviewPanel";

const toInput = ({ webPausedUntilMs: _paused, isVerified: _verified, ...rules }: StoreReception): ReceptionInput => ({
	...rules,
	durations: rules.durations.map((row) => ({ ...row })),
});

export function hasBadDurations(rows: StoreReception["durations"]): boolean {
	const sorted = [...rows].sort((a, b) => a.minParty - b.minParty);
	return sorted.some(
		(row, index) => row.minParty > row.maxParty || (index > 0 && row.minParty <= sorted[index - 1]!.maxParty),
	);
}
const STAYS = [60, 90, 120, 150, 180, 210, 240];
const TURNOVERS = [0, 5, 10, 15, 20, 30, 45, 60];
const AHEAD = [7, 14, 30, 60, 90, 180, 365];
const EXPIRE_HOURS = [1, 3, 6, 12, 24, 48, 72];
/** 満席のときに、短い滞在時間を案内しない */
const NO_SHORT = "none";

export function ReceptionForm({ saved }: { saved: StoreReception }) {
	const t = useT(receptionMessages);
	const check = useT(checkMessages);
	const { store } = useStore();
	const form = useDraft(saved);
	const { draft, set } = form;
	const [hasTried, setHasTried] = useState(false);
	const [isPreviewOpen, setIsPreviewOpen] = useState(false);
	const writer = useRevisedSave<StoreReception>(store.id, "/reception", form, saved, toInput);

	const isBadParty = draft.webMinParty > draft.webMaxParty;
	const isBadRows = hasBadDurations(draft.durations);
	const errorCount = Number(isBadParty) + Number(isBadRows);
	const save = async () => {
		setHasTried(true);
		if (errorCount === 0 && (await writer.save())) setHasTried(false);
	};
	const missing = writer.error?.code === "NOT_READY_TO_PUBLISH" ? (writer.error.details.missing as string[]) : null;
	const minutes = (values: readonly number[], current: number) =>
		withCurrent(values, current).map((n) => ({
			value: String(n),
			label: n === 0 ? t("none") : t("minutes", { n }),
		}));
	const before = (values: readonly number[], current: number) =>
		withCurrent(values, current).map((n) => ({ value: String(n), label: beforeText(n, t) }));
	const setRow = (index: number, patch: Partial<StoreReception["durations"][number]>) =>
		set({ durations: draft.durations.map((row, at) => (at === index ? { ...row, ...patch } : row)) });
	const preview = <PreviewPanel storeId={store.id} input={errorCount > 0 ? null : toInput(draft)} />;
	const impacts = receptionImpacts(form.base, draft);

	return (
		<>
			{writer.isConflict && <ConflictNotice onTakeTheirs={writer.takeTheirs} onKeepMine={writer.keepMine} />}
			{missing ? (
				<div role="alert">
					<Notice
						tone="danger"
						title={t("notReady", { items: missing.map((key) => check(key as "verified")).join("、") })}
						action={<LinkButton to={`/app/start?store=${store.id}`}>{t("openSetup")}</LinkButton>}
					/>
				</div>
			) : (
				<FormError text={writer.errorText} />
			)}
			<div className="grid gap-x-4 gap-y-5 lg:grid-cols-[minmax(0,1fr)_340px]">
				<div className="flex min-w-0 flex-col gap-5">
					<Section title={t("web")}>
						<Switch
							label={t("webEnabled")}
							description={draft.webEnabled ? t("webOnHint") : t("webOffHint")}
							checked={draft.webEnabled}
							disabledReason={!saved.isVerified && !draft.webEnabled ? t("needVerify") : null}
							onChange={(webEnabled) => set({ webEnabled })}
						/>
						{draft.webPausedUntilMs !== null && draft.webPausedUntilMs > Date.now() && (
							<Notice tone="warn">{t("paused", { time: formatTime(draft.webPausedUntilMs, store.timeZone) })}</Notice>
						)}
						<Button className="self-start lg:hidden" onClick={() => setIsPreviewOpen(true)}>
							{t("preview")}
						</Button>
					</Section>
					<Section title={t("confirm")}>
						<RadioList
							label={t("confirm")}
							value={draft.webConfirmMode}
							onChange={(webConfirmMode) => set({ webConfirmMode })}
							options={[
								{ value: "instant", label: t("instant"), description: t("instantHint") },
								{ value: "request", label: t("request"), description: t("requestHint") },
							]}
						/>
						{draft.webConfirmMode === "request" && (
							<Field label={t("expire")} className="max-w-60">
								<Select
									value={String(draft.requestExpireHours)}
									onChange={(value) => set({ requestExpireHours: Number(value) })}
									options={withCurrent(EXPIRE_HOURS, draft.requestExpireHours).map((n) => ({
										value: String(n),
										label: t("hours", { n }),
									}))}
								/>
							</Field>
						)}
					</Section>
					<Section title={t("party")} description={t("partyHint")}>
						<div className="flex flex-wrap gap-5">
							<Field label={t("partyMin")}>
								<Stepper
									min={1}
									max={99}
									unit={t("people")}
									value={draft.webMinParty}
									onChange={(webMinParty) => set({ webMinParty })}
								/>
							</Field>
							<Field label={t("partyMax")} error={hasTried && isBadParty ? t("badParty") : null}>
								<Stepper
									min={1}
									max={99}
									unit={t("people")}
									value={draft.webMaxParty}
									onChange={(webMaxParty) => set({ webMaxParty })}
								/>
							</Field>
						</div>
					</Section>
					<Section title={t("window")}>
						<div className="grid gap-x-4 gap-y-5 sm:grid-cols-2">
							<Field label={t("lead_")}>
								<Select
									value={String(draft.webLeadMinutes)}
									onChange={(value) => set({ webLeadMinutes: Number(value) })}
									options={before(LEAD_MINUTES, draft.webLeadMinutes)}
								/>
							</Field>
							<Field label={t("ahead")}>
								<Select
									value={String(draft.webMaxDaysAhead)}
									onChange={(value) => set({ webMaxDaysAhead: Number(value) })}
									options={withCurrent(AHEAD, draft.webMaxDaysAhead).map((n) => ({
										value: String(n),
										label: t("daysAhead", { n }),
									}))}
								/>
							</Field>
							<Field label={t("change")}>
								<Select
									value={String(draft.webChangeDeadlineMinutes)}
									onChange={(value) => set({ webChangeDeadlineMinutes: Number(value) })}
									options={before(CHANGE_MINUTES, draft.webChangeDeadlineMinutes)}
								/>
							</Field>
							<Field label={t("slot")}>
								<Select
									value={String(draft.slotMinutes)}
									onChange={(value) => set({ slotMinutes: Number(value) as StoreReception["slotMinutes"] })}
									options={[15, 30, 60].map((n) => ({ value: String(n), label: t("slotEvery", { n }) }))}
								/>
							</Field>
						</div>
					</Section>
					<Section title={t("stay")} description={t("stayHint")}>
						<Field label={t("stayDefault")} className="max-w-60">
							<Select
								value={String(draft.defaultDurationMinutes)}
								onChange={(value) => set({ defaultDurationMinutes: Number(value) })}
								options={minutes(STAYS, draft.defaultDurationMinutes)}
							/>
						</Field>
						<Field label={t("byParty")} hint={t("shortHint")} error={hasTried && isBadRows ? t("badRows") : null}>
							<div className="flex flex-col gap-2">
								{draft.durations.map((row, index) => (
									<div
										key={index}
										className="grid grid-cols-[1fr_auto_1fr_auto] items-center gap-2 max-md:pb-3 md:flex">
										<PartySelect
											label={t("rowMin", { n: index + 1 })}
											value={row.minParty}
											onChange={(minParty) => setRow(index, { minParty })}
										/>
										<span aria-hidden>〜</span>
										<PartySelect
											label={t("rowMax", { n: index + 1 })}
											value={row.maxParty}
											onChange={(maxParty) => setRow(index, { maxParty })}
										/>
										<div className="flex gap-2 max-md:col-span-4 max-md:row-start-2">
											<Select
												aria-label={t("rowMinutes", { n: index + 1 })}
												className="max-md:min-w-0 max-md:flex-1 md:w-28"
												value={String(row.durationMinutes)}
												onChange={(value) => {
													const durationMinutes = Number(value);
													setRow(index, {
														durationMinutes,
														shortMinutes: keepShort(row.shortMinutes, durationMinutes),
													});
												}}
												options={minutes(STAYS, row.durationMinutes)}
											/>
											<Select
												aria-label={t("rowShort", { n: index + 1 })}
												className="max-md:min-w-0 max-md:flex-[1.4] md:w-44"
												value={row.shortMinutes === null ? NO_SHORT : String(row.shortMinutes)}
												onChange={(value) => setRow(index, { shortMinutes: value === NO_SHORT ? null : Number(value) })}
												options={[
													{ value: NO_SHORT, label: t("shortNone") },
													...(row.shortMinutes === null
														? shortStaysOf(row.durationMinutes)
														: withCurrent(shortStaysOf(row.durationMinutes), row.shortMinutes)
													).map((n) => ({ value: String(n), label: t("shortMinutes", { n }) })),
												]}
											/>
										</div>
										<IconButton
											className="max-md:col-start-4 max-md:row-start-1"
											label={t("removeRow", { min: row.minParty, max: row.maxParty })}
											onClick={() => set({ durations: draft.durations.filter((_, at) => at !== index) })}>
											<X aria-hidden className="size-5" />
										</IconButton>
									</div>
								))}
								{draft.durations.length < 10 && (
									<Button
										variant="quiet"
										className="-ml-3 self-start !px-3"
										icon={<Plus aria-hidden className="size-4" />}
										onClick={() => {
											const from = Math.min(99, Math.max(0, ...draft.durations.map((row) => row.maxParty)) + 1);
											set({
												durations: [
													...draft.durations,
													{
														minParty: from,
														maxParty: 99,
														durationMinutes: draft.defaultDurationMinutes,
														shortMinutes: null,
													},
												],
											});
										}}>
										{t("addRow")}
									</Button>
								)}
							</div>
						</Field>
						<Field label={t("turnover")} hint={t("turnoverHint")} className="max-w-60">
							<Select
								value={String(draft.turnoverMinutes)}
								onChange={(value) => set({ turnoverMinutes: Number(value) })}
								options={minutes(TURNOVERS, draft.turnoverMinutes)}
							/>
						</Field>
					</Section>
					<Section
						id="freeze"
						title={t("freeze")}
						description={t("freezeHint")}
						aside={
							<LinkButton variant="quiet" to={`/app/${store.id}/seating#mode`}>
								{t("freezeMode")}
							</LinkButton>
						}>
						<Field label={t("freezeAt")} hint={t("freezeAtHint")}>
							<Select
								value={String(draft.freezeMinutesBeforeOpen)}
								onChange={(value) => set({ freezeMinutesBeforeOpen: Number(value) })}
								options={withCurrent(FREEZE_MINUTES, draft.freezeMinutesBeforeOpen).map((n) => ({
									value: String(n),
									label: beforeOpenText(n, t),
								}))}
							/>
						</Field>
					</Section>
					<Section title={t("limits")} description={t("limitsHint")}>
						<div className="flex flex-col gap-1">
							<Limit
								label={t("arrivalGroups")}
								unit={t("groups")}
								start={4}
								value={draft.arrivalMaxGroups}
								onChange={(arrivalMaxGroups) => set({ arrivalMaxGroups })}
							/>
							<Limit
								label={t("arrivalCovers")}
								unit={t("people")}
								start={12}
								value={draft.arrivalMaxCovers}
								onChange={(arrivalMaxCovers) => set({ arrivalMaxCovers })}
							/>
							<Limit
								label={t("concurrent")}
								unit={t("people")}
								start={40}
								value={draft.concurrentMaxCovers}
								onChange={(concurrentMaxCovers) => set({ concurrentMaxCovers })}
							/>
						</div>
						<Checkbox
							label={t("waitlist")}
							description={t("waitlistHint")}
							checked={draft.waitlistEnabled}
							onChange={(waitlistEnabled) => set({ waitlistEnabled })}
						/>
					</Section>
					<Section title={t("texts")}>
						<FormStack>
							<Field label={t("prompt")} hint={t("promptHint")} showOptional>
								<Textarea
									maxLength={200}
									value={draft.guestNotePrompt ?? ""}
									onChange={(event) => set({ guestNotePrompt: event.target.value || null })}
								/>
							</Field>
							<Field label={t("policy")} hint={t("policyHint")} showOptional>
								<Textarea
									rows={3}
									maxLength={1000}
									value={draft.cancelPolicyText ?? ""}
									onChange={(event) => set({ cancelPolicyText: event.target.value || null })}
								/>
							</Field>
						</FormStack>
					</Section>
					{impacts.length > 0 && <ImpactSection impacts={impacts} className="lg:hidden" />}
				</div>
				<aside aria-label={t("preview")} className="max-lg:hidden lg:sticky lg:top-4 lg:self-start">
					{impacts.length > 0 && <ImpactSection impacts={impacts} />}
					<Section title={t("preview")}>{preview}</Section>
				</aside>
			</div>
			<Sheet isOpen={isPreviewOpen} onClose={() => setIsPreviewOpen(false)} title={t("preview")}>
				{isPreviewOpen && preview}
			</Sheet>
			<SaveBar
				isDirty={form.isDirty}
				isSaving={writer.isBusy}
				errorCount={hasTried ? errorCount : 0}
				onSave={() => void save()}
				onDiscard={() => {
					form.accept(saved);
					setHasTried(false);
					writer.clearError();
				}}
			/>
		</>
	);
}

function PartySelect({ label, value, onChange }: { label: string; value: number; onChange: (value: number) => void }) {
	const t = useT(receptionMessages);
	return (
		<Select
			aria-label={label}
			className="md:w-28"
			value={String(value)}
			onChange={(next) => onChange(Number(next))}
			options={[...Array.from({ length: 30 }, (_, index) => index + 1), 40, 50, 99, value]
				.filter((n, index, all) => all.indexOf(n) === index)
				.sort((a, b) => a - b)
				.map((n) => ({ value: String(n), label: n === 99 ? "99名〜" : `${n}${t("people")}` }))}
		/>
	);
}

/** 上限を «付ける / 付けない»。空の数の欄に «0» を入れて全部止めてしまう間違いを防ぐ */
function Limit({
	label,
	unit,
	value,
	start,
	onChange,
}: {
	label: string;
	unit: string;
	value: number | null;
	start: number;
	onChange: (value: number | null) => void;
}) {
	const t = useT(receptionMessages);
	return (
		<div className="flex flex-wrap items-center justify-between gap-x-4">
			<Checkbox label={label} checked={value !== null} onChange={(isOn) => onChange(isOn ? start : null)} />
			{value === null ? (
				<span className="text-note text-ink-3">{t("noLimit")}</span>
			) : (
				<Stepper label={label} unit={unit} min={1} max={500} value={value} onChange={onChange} />
			)}
		</div>
	);
}
