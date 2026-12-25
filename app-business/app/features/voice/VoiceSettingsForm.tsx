import { MAX_TRANSFER_HOURS, type VoiceSettings } from "@shared/contracts/voice";
import type { ApiErrorCode } from "@shared/contracts/errors";
import { JA } from "@shared/domain/voice/say.ja";
import { formatClock } from "@shared/domain/storeHours";
import { useQueryClient } from "@tanstack/react-query";
import { Plus, Volume2, VolumeX, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { isApiError } from "../../lib/api";
import { useT } from "../../lib/i18n";
import { formatPhone } from "../../lib/phone";
import { useStore } from "../../lib/store";
import {
	Button,
	Checkbox,
	ChipGroup,
	ChipMultiGroup,
	Facts,
	Field,
	FormStack,
	IconButton,
	Input,
	LinkButton,
	Notice,
	RadioList,
	SaveBar,
	Section,
	Select,
	showToast,
	Stepper,
	Textarea,
} from "../../ui";
import { ConflictNotice } from "../store-setup/ConflictNotice";
import { DAY_NAMES, DAY_ORDER } from "../store-setup/hours/messages";
import { FormError } from "../store-setup/SettingsPage";
import { useDraft } from "../store-setup/useDraft";
import { voiceApi } from "./api";
import { FAILED, settingsFailures, settingsMessages } from "./messages";
import { canAddFact, errorsOf, toDraft, toInput, type SettingsDraft } from "./settings-draft";
import { canSpeak, japaneseVoices, speak, watchVoices, type Speaking } from "./speech";

const DAYS = DAY_ORDER.map((day) => ({ value: String(day), label: DAY_NAMES[day] }));
const CLOCKS = Array.from({ length: 24 * 4 + 1 }, (_, index) => 5 * 60 + index * 15).map((minute) => ({
	value: String(minute),
	label: formatClock(minute),
}));
/** 記録を残す期間の選択肢。ほかの長さで保存されていたら、それも並べる */
const KEEP_DAYS = [7, 30, 90, 180, 365];

type Part = { draft: SettingsDraft; set: (patch: Partial<SettingsDraft>) => void };

export function VoiceSettingsForm({ saved }: { saved: VoiceSettings }) {
	const t = useT(settingsMessages);
	const { store } = useStore();
	const client = useQueryClient();
	const { draft, set, accept, isDirty } = useDraft(toDraft(saved));
	const [hasTried, setHasTried] = useState(false);
	const [isSaving, setIsSaving] = useState(false);
	const [failure, setFailure] = useState<ApiErrorCode | "unknown" | null>(null);
	const errors = errorsOf(draft);
	const isConflict = failure === "EDITED_BY_OTHERS";

	const save = async (lockNo = draft.lockNo) => {
		setHasTried(true);
		if (errors.count > 0) return;
		setIsSaving(true);
		setFailure(null);
		const key = ["voice", store.id, "settings"];
		try {
			const next = await voiceApi(store.id).save({ ...toInput(draft), lockNo });
			client.setQueryData(key, next);
			void client.invalidateQueries({ queryKey: ["voice", store.id, "trial"] });
			accept(toDraft(next));
			setHasTried(false);
			showToast({ message: t("saved") });
		} catch (error) {
			const code = (isApiError(error) && (error.code as ApiErrorCode | null)) || "unknown";
			setFailure(code);
			if (code === "EDITED_BY_OTHERS") void client.invalidateQueries({ queryKey: key });
		} finally {
			setIsSaving(false);
		}
	};
	const part = { draft, set };
	return (
		<>
			{isConflict ? (
				<ConflictNotice
					onTakeTheirs={() => {
						setFailure(null);
						accept(toDraft(saved));
					}}
					onKeepMine={() => void save(saved.lockNo)}
				/>
			) : (
				<FormError text={failure && ((failure !== "unknown" && settingsFailures[failure]) || FAILED)} />
			)}
			{saved.phone ? (
				<PhonePart {...part} phone={saved.phone} />
			) : (
				<div className="pb-8">
					<Notice title={t("notConnected")}>{t("notConnectedBody")}</Notice>
				</div>
			)}
			<ConfirmPart {...part} isTestOnly={!saved.isPractice && !saved.phone} />
			<GreetingPart {...part} storeName={saved.storeName} />
			<RangePart {...part} webMaxParty={saved.webMaxParty} />
			<AskPart {...part} />
			<TransferPart {...part} errors={hasTried ? errors : null} />
			<FactsPart {...part} errors={hasTried ? errors : null} pageFacts={saved.pageFacts} />
			<RecordPart {...part} />
			<SaveBar
				isDirty={isDirty}
				isSaving={isSaving}
				errorCount={hasTried ? errors.count : 0}
				onSave={() => void save()}
				onDiscard={() => {
					accept(toDraft(saved));
					setHasTried(false);
					setFailure(null);
				}}
			/>
		</>
	);
}

/** お客様からの電話を受けるかどうか。番号が開通するまでは切り替えられない */
function PhonePart({ draft, set, phone }: Part & { phone: NonNullable<VoiceSettings["phone"]> }) {
	const t = useT(settingsMessages);
	return (
		<Section title={t("phoneTitle")}>
			<Facts
				items={[
					{ label: t("phoneNumber"), value: formatPhone(phone.e164) },
					{
						label: t("phoneState"),
						value: t(phone.hasReceived ? "phoneReceived" : phone.isActive ? "phoneWaiting" : "phonePending"),
					},
				]}
			/>
			<Checkbox
				label={t("answering")}
				description={t("answeringBody")}
				checked={draft.isAnswering}
				disabled={!phone.isActive}
				onChange={(isAnswering) => set({ isAnswering })}
			/>
			{draft.isAnswering && draft.confirmMode === "test" && <Notice tone="warn">{t("answeringTest")}</Notice>}
		</Section>
	);
}

function ConfirmPart({ draft, set, isTestOnly }: Part & { isTestOnly: boolean }) {
	const t = useT(settingsMessages);
	return (
		<Section title={t("confirmTitle")}>
			{isTestOnly && <Notice>{t("confirmOnlyPractice")}</Notice>}
			<RadioList
				label={t("confirmTitle")}
				value={draft.confirmMode}
				onChange={(confirmMode) => set({ confirmMode })}
				options={[
					{ value: "auto", label: t("confirmAuto"), description: t("confirmAutoBody") },
					{ value: "request", label: t("confirmRequest"), description: t("confirmRequestBody") },
					{ value: "test", label: t("confirmTest"), description: t("confirmTestBody") },
				]}
			/>
		</Section>
	);
}

// ---- 名乗りと声 ----

function useJapaneseVoices() {
	const [names, setNames] = useState<string[]>([]);
	useEffect(() => {
		const read = () => setNames([...new Set(japaneseVoices().map(({ name }) => name))]);
		read();
		return watchVoices(read);
	}, []);
	return names;
}

function GreetingPart({ draft, set, storeName }: Part & { storeName: string }) {
	const t = useT(settingsMessages);
	const voices = useJapaneseVoices();
	const speaking = useRef<Speaking | null>(null);
	const [isSpeaking, setIsSpeaking] = useState(false);
	useEffect(() => () => speaking.current?.stop(), []);
	const greeting = JA.greeting({
		name: draft.greetingName?.trim() || storeName,
		nameReading: null,
		greetingExtra: draft.greetingExtra?.trim() || null,
		isRecording: false,
	});
	const toggle = async () => {
		if (isSpeaking) return speaking.current?.stop();
		setIsSpeaking(true);
		speaking.current = speak([greeting.speech], draft);
		await speaking.current.done;
		setIsSpeaking(false);
	};
	const isMissing = draft.voiceName !== null && !voices.includes(draft.voiceName);
	return (
		<Section title={t("voiceTitle")}>
			<FormStack>
				<Field label={t("greetingName")} hint={t("greetingNameHint", { name: storeName })} showOptional>
					<Input
						value={draft.greetingName ?? ""}
						maxLength={60}
						onChange={(event) => set({ greetingName: event.target.value || null })}
					/>
				</Field>
				<Field label={t("greetingExtra")} hint={t("greetingExtraHint")} showOptional>
					<Input
						value={draft.greetingExtra ?? ""}
						maxLength={80}
						onChange={(event) => set({ greetingExtra: event.target.value || null })}
					/>
				</Field>
				{canSpeak() && (
					<Field label={t("voiceName")}>
						<Select
							className="max-w-sm"
							value={draft.voiceName ?? "default"}
							onChange={(name) => set({ voiceName: name === "default" ? null : name })}
							options={[
								{ value: "default", label: t("voiceDefault") },
								...voices.map((name) => ({ value: name, label: name })),
								...(isMissing
									? [{ value: draft.voiceName!, label: t("voiceMissing", { name: draft.voiceName! }) }]
									: []),
							]}
						/>
					</Field>
				)}
				<div className="flex flex-col gap-1.5">
					<p className="text-body font-semibold">{t("rate")}</p>
					<ChipGroup
						label={t("rate")}
						value={draft.speakingRate}
						onChange={(speakingRate) => set({ speakingRate })}
						options={[
							{ value: "slow", label: t("slow") },
							{ value: "normal", label: t("normal") },
							{ value: "fast", label: t("fast") },
						]}
					/>
				</div>
				<div className="flex flex-col gap-2 rounded-m bg-surface-2 p-3.5">
					<p className="text-sub font-semibold text-ink-3">{t("preview")}</p>
					<p className="text-body wrap-anywhere">{greeting.text}</p>
					{canSpeak() && (
						<Button
							className="self-start"
							icon={
								isSpeaking ? <VolumeX aria-hidden className="size-5" /> : <Volume2 aria-hidden className="size-5" />
							}
							onClick={() => void toggle()}>
							{isSpeaking ? t("stop") : t("listen")}
						</Button>
					)}
				</div>
			</FormStack>
		</Section>
	);
}

// ---- 受ける範囲 ----

function RangePart({ draft, set, webMaxParty }: Part & { webMaxParty: number }) {
	const t = useT(settingsMessages);
	const { store, can } = useStore();
	return (
		<Section title={t("rangeTitle")} description={t("rangeBody")}>
			{can("booking_settings:write") && (
				<div>
					<LinkButton to={`/app/${store.id}/settings/reception`}>{t("openReception")}</LinkButton>
				</div>
			)}
			<p className="pt-2 text-body font-semibold">{t("maxParty")}</p>
			<RadioList
				label={t("maxParty")}
				value={draft.maxParty === null ? "same" : "own"}
				onChange={(value) => set({ maxParty: value === "same" ? null : Math.max(1, Math.min(webMaxParty, 6)) })}
				options={[
					{ value: "same", label: t("maxPartySame", { n: webMaxParty }) },
					{ value: "own", label: t("maxPartyOwn"), description: t("maxPartyHint") },
				]}
			/>
			{draft.maxParty !== null && (
				<Stepper
					label={t("maxParty")}
					value={draft.maxParty}
					onChange={(maxParty) => set({ maxParty })}
					min={1}
					max={Math.max(webMaxParty, draft.maxParty)}
					unit={t("partyUnit")}
				/>
			)}
			<div className="pt-2">
				<p className="text-body font-semibold">{t("allowTitle")}</p>
				<Checkbox
					label={t("allowChange")}
					checked={draft.allowChange}
					onChange={(allowChange) => set({ allowChange })}
				/>
				<Checkbox
					label={t("allowCancel")}
					checked={draft.allowCancel}
					onChange={(allowCancel) => set({ allowCancel })}
				/>
				<p className="text-note text-ink-3">{t("allowBody")}</p>
			</div>
		</Section>
	);
}

function AskPart({ draft: { ask }, set }: Part) {
	const t = useT(settingsMessages);
	const check = (key: "children" | "seat" | "allergies", label: string) => (
		<Checkbox
			label={label}
			checked={ask[key] === "ask"}
			onChange={(isAsked) => set({ ask: { ...ask, [key]: isAsked ? "ask" : "skip" } })}
		/>
	);
	return (
		<Section title={t("askTitle")} description={t("askBody")}>
			<div>
				{check("children", t("askChildren"))}
				{check("seat", t("askSeat"))}
				{check("allergies", t("askAllergies"))}
			</div>
			<Field label={t("askCourse")}>
				<Select
					className="max-w-sm"
					value={ask.course}
					onChange={(course) => set({ ask: { ...ask, course } })}
					options={[
						{ value: "skip", label: t("courseSkip") },
						{ value: "ask", label: t("courseAsk") },
						{ value: "required", label: t("courseRequired") },
					]}
				/>
			</Field>
		</Section>
	);
}

// ---- 店の人につなぐ ----

function TransferPart({ draft, set, errors }: Part & { errors: ReturnType<typeof errorsOf> | null }) {
	const t = useT(settingsMessages);
	const { transferHours } = draft;
	const change = (key: string, patch: Partial<(typeof transferHours)[number]>) =>
		set({ transferHours: transferHours.map((hours) => (hours.key === key ? { ...hours, ...patch } : hours)) });
	return (
		<Section title={t("transferTitle")} description={t("transferBody")}>
			<FormStack>
				<Field
					label={t("transferPhone")}
					hint={t("transferPhoneHint")}
					error={errors?.transferPhone ? t("phoneError") : null}
					showOptional>
					<Input
						type="tel"
						inputMode="tel"
						autoComplete="off"
						className="max-w-60"
						value={draft.transferPhone}
						onChange={(event) => set({ transferPhone: event.target.value })}
					/>
				</Field>
				{draft.transferPhone.trim() !== "" && (
					<div className="flex flex-col gap-3">
						<div>
							<p className="text-body font-semibold">{t("hoursTitle")}</p>
							{transferHours.length === 0 && <p className="text-note text-ink-3">{t("hoursAlways")}</p>}
						</div>
						{transferHours.map(({ key, daysOfWeek, startMinute, endMinute }) => (
							<fieldset key={key} className="flex flex-col gap-3 rounded-m border border-line-strong p-3.5">
								<legend className="sr-only">{t("hoursTitle")}</legend>
								<div className="flex items-start justify-between gap-2">
									<Field label={t("days")} error={errors?.hours.has(key) ? t("hoursError") : null}>
										<ChipMultiGroup
											label={t("days")}
											options={DAYS}
											value={daysOfWeek.map(String)}
											onChange={(next) => change(key, { daysOfWeek: next.map(Number).sort((a, b) => a - b) })}
										/>
									</Field>
									<IconButton
										label={t("removeHours")}
										onClick={() => set({ transferHours: transferHours.filter((hours) => hours.key !== key) })}>
										<X aria-hidden className="size-5" />
									</IconButton>
								</div>
								<div className="grid max-w-sm grid-cols-2 gap-2">
									<Field label={t("from")}>
										<Select
											options={CLOCKS}
											value={String(startMinute)}
											onChange={(value) => change(key, { startMinute: Number(value) })}
										/>
									</Field>
									<Field label={t("to")}>
										<Select
											options={CLOCKS}
											value={String(endMinute)}
											onChange={(value) => change(key, { endMinute: Number(value) })}
										/>
									</Field>
								</div>
							</fieldset>
						))}
						{transferHours.length < MAX_TRANSFER_HOURS && (
							<Button
								className="self-start"
								icon={<Plus aria-hidden className="size-4" />}
								onClick={() =>
									set({
										transferHours: [
											...transferHours,
											{
												key: crypto.randomUUID(),
												daysOfWeek: [0, 1, 2, 3, 4, 5, 6],
												startMinute: 10 * 60,
												endMinute: 22 * 60,
											},
										],
									})
								}>
								{t("addHours")}
							</Button>
						)}
					</div>
				)}
			</FormStack>
		</Section>
	);
}

// ---- よくある質問への答え ----

function FactsPart({
	draft,
	set,
	errors,
	pageFacts,
}: Part & { errors: ReturnType<typeof errorsOf> | null; pageFacts: VoiceSettings["pageFacts"] }) {
	const t = useT(settingsMessages);
	const { store, can } = useStore();
	const { facts } = draft;
	const change = (key: string, patch: Partial<(typeof facts)[number]>) =>
		set({ facts: facts.map((fact) => (fact.key === key ? { ...fact, ...patch } : fact)) });
	return (
		<Section title={t("factsTitle")} description={t("factsBody")}>
			<div className="flex flex-col gap-2">
				<h3 className="text-body font-semibold">{t("pageFacts")}</h3>
				{pageFacts.length > 0 ? (
					<Facts items={pageFacts.map(({ label, answer }) => ({ label, value: answer }))} />
				) : (
					<p className="text-note text-ink-3">{t("pageFactsEmpty")}</p>
				)}
				{can("store_profile:write") && (
					<div>
						<LinkButton to={`/app/${store.id}/page/basic`}>{t("openPage")}</LinkButton>
					</div>
				)}
			</div>
			<div className="flex flex-col gap-3 pt-3">
				<h3 className="text-body font-semibold">{t("ownFacts")}</h3>
				{facts.map(({ key, keywords, answer }) => (
					<fieldset key={key} className="flex items-start gap-2 rounded-m border border-line-strong p-3.5">
						<legend className="sr-only">{keywords || t("ownFacts")}</legend>
						<div className="flex min-w-0 flex-1 flex-col gap-3">
							<Field
								label={t("keywords")}
								hint={t("keywordsHint")}
								error={errors?.facts.has(key) ? t("factError") : null}>
								<Input value={keywords} onChange={(event) => change(key, { keywords: event.target.value })} />
							</Field>
							<Field label={t("answer")}>
								<Textarea
									value={answer}
									maxLength={200}
									onChange={(event) => change(key, { answer: event.target.value })}
								/>
							</Field>
						</div>
						<IconButton
							label={t("removeFact")}
							onClick={() => set({ facts: facts.filter((fact) => fact.key !== key) })}>
							<X aria-hidden className="size-5" />
						</IconButton>
					</fieldset>
				))}
				{canAddFact(draft) && (
					<Button
						className="self-start"
						icon={<Plus aria-hidden className="size-4" />}
						onClick={() => set({ facts: [...facts, { key: crypto.randomUUID(), keywords: "", answer: "" }] })}>
						{t("addFact")}
					</Button>
				)}
			</div>
		</Section>
	);
}

function RecordPart({ draft, set }: Part) {
	const t = useT(settingsMessages);
	const days = [...new Set([...KEEP_DAYS, draft.transcriptDays])].sort((a, b) => a - b);
	return (
		<Section title={t("recordTitle")} description={t("recordBody")}>
			<Facts items={[{ label: t("recordAudio"), value: t("recordAudioValue") }]} />
			<Field label={t("keepDays")}>
				<Select
					className="max-w-60"
					value={String(draft.transcriptDays)}
					onChange={(value) => set({ transcriptDays: Number(value) })}
					options={days.map((n) => ({ value: String(n), label: t("daysValue", { n }) }))}
				/>
			</Field>
		</Section>
	);
}
