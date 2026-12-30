import type { VoiceTrialSetup } from "@shared/contracts/voice";
import { Mic, Phone, PhoneOff } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { useExternalStore } from "../../lib/externalStore";
import { useT } from "../../lib/i18n";
import { formatPhone, toE164 } from "../../lib/phone";
import { useStore } from "../../lib/store";
import { formatDate, formatTime } from "../../lib/time";
import { useLedger, useLedgerDay, useNow, useToday } from "../../offline";
import {
	Button,
	ChipGroup,
	ErrorState,
	Facts,
	Field,
	Input,
	LinkButton,
	Notice,
	Page,
	Section,
	SkeletonRows,
	Tabs,
} from "../../ui";
import { Timeline, useIsPhone } from "../ledger";
import { useRefreshVoice, useTrialSetup, voiceApi } from "./api";
import { CallResults, OutcomeBadge, Transcript } from "./call-parts";
import { Conversation, type ConversationState, type Problem } from "./conversation";
import { useDraftFacts } from "./format";
import { LiveConversation } from "./live-conversation";
import { canCall, openMicrophone } from "./live-line";
import { voiceMessages } from "./messages";
import { RatingForm } from "./RatingForm";
import { canListen, listen, speak } from "./speech";
import { useShowCard } from "./useShowCard";

/** 使われていない番号帯。お試しの既定にして、実在の番号を入れさせない */
const SAMPLE_PHONE = "+819000001234";

/** 電話応対のテスト。左で話し、右の台帳に予約が入るところまでを 1 画面で確かめる */
export function TrialScreen() {
	const t = useT(voiceMessages);
	const { store } = useStore();
	const setup = useTrialSetup(store.id);
	return (
		<Page title={t("tryCall")} backTo={{ to: `/app/${store.id}/calls`, label: t("backToCalls") }} isDemo>
			{setup.data ? (
				<Trial setup={setup.data} />
			) : setup.isError ? (
				<ErrorState error={setup.error} onRetry={() => void setup.refetch()} />
			) : (
				<SkeletonRows />
			)}
		</Page>
	);
}

function useConversation(setup: VoiceTrialSetup) {
	const { store } = useStore();
	const ledger = useLedger();
	const refresh = useRefreshVoice(store.id);
	const [choice] = useState(() => ({ voiceName: setup.voiceName, speakingRate: setup.speakingRate }));
	const conversation = useMemo(
		() =>
			new Conversation({
				api: voiceApi(store.id),
				speak: (lines) => speak(lines, choice),
				listen,
				newId: () => crypto.randomUUID(),
				onAdvance: () => void ledger.requestSync(),
			}),
		[store.id, choice, ledger],
	);
	const live = useMemo(
		() =>
			new LiveConversation({
				api: voiceApi(store.id),
				openMicrophone,
				newId: () => crypto.randomUUID(),
				onAdvance: () => void ledger.requestSync(),
			}),
		[store.id, ledger],
	);
	/** 音声モデルと話しているか、ブラウザの音声認識か文字で話しているか */
	const [isLive, setIsLive] = useState(false);
	const ruleState = useExternalStore(conversation.state);
	const liveState = useExternalStore(live.state);
	const state = isLive ? liveState : ruleState;
	useEffect(
		() => () => {
			conversation.dispose();
			live.dispose();
		},
		[conversation, live],
	);
	const start = (callerPhoneE164: string | null, way: Way) => {
		setIsLive(way === "live");
		void (way === "live" ? live.start(callerPhoneE164) : conversation.start(callerPhoneE164, way === "voice"));
	};
	const isOver = state.phase === "ended";
	useEffect(() => {
		if (isOver) void refresh();
		// refresh は描くたびに新しい関数になる。通話が終わった 1 回だけ読み直す
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [isOver]);
	return { conversation, live: isLive ? live : null, state, start };
}
type Way = "live" | "voice" | "text";
type Start = (callerPhoneE164: string | null, way: Way) => void;

function Trial({ setup }: { setup: VoiceTrialSetup }) {
	const t = useT(voiceMessages);
	const isPhone = useIsPhone();
	const { conversation, live, state, start } = useConversation(setup);
	const [tab, setTab] = useState<"talk" | "ledger">("talk");
	const talk =
		state.phase === "ready" || (state.phase === "connecting" && !state.call) ? (
			<StartForm setup={setup} onStart={start} state={state} />
		) : state.phase === "ended" ? (
			<Ended
				state={state}
				onCallAgain={() => start(state.call!.callerPhoneE164, live ? "live" : state.isVoice ? "voice" : "text")}
			/>
		) : live ? (
			<LiveTalk conversation={live} state={state} />
		) : (
			<Talk conversation={conversation} state={state} />
		);
	const result = <LedgerSide state={state} />;
	if (isPhone) {
		return (
			<Tabs
				label={t("tryCall")}
				value={tab}
				onChange={setTab}
				items={[
					{ value: "talk", label: t("conversation") },
					{ value: "ledger", label: t("ledger") },
				]}>
				{tab === "talk" ? talk : result}
			</Tabs>
		);
	}
	return (
		<div className="grid grid-cols-[minmax(320px,2fr)_minmax(0,3fr)] items-start gap-x-4 gap-y-5">
			{talk}
			{result}
		</div>
	);
}

// ---- かける前 ----

function StartForm({ setup, onStart, state }: { setup: VoiceTrialSetup; onStart: Start; state: ConversationState }) {
	const t = useT(voiceMessages);
	const hasMicrophone = canListen();
	const hasLive = setup.live !== "not_configured" && canCall();
	const limit = setup.live === "ready" ? undefined : t(setup.live === "daily_calls" ? "limitDaily" : "limitMonthly");
	const [caller, setCaller] = useState<"shown" | "hidden">("shown");
	const [phone, setPhone] = useState(formatPhone(SAMPLE_PHONE));
	const [way, setWay] = useState<Way>(hasLive && !limit ? "live" : hasMicrophone ? "voice" : "text");
	const [hasError, setHasError] = useState(false);
	const start = (event: FormEvent) => {
		event.preventDefault();
		const number = toE164(phone);
		if (caller === "shown" && !number) return setHasError(true);
		onStart(caller === "shown" ? number : null, way);
	};
	const notice = !setup.isPractice
		? (["trialTitle", "trialBody"] as const)
		: (["practiceTitle", setup.confirmMode === "test" ? "practiceTestBody" : "practiceBody"] as const);
	return (
		<form noValidate onSubmit={start} className="flex flex-col gap-5">
			<Notice title={t(notice[0])}>{t(notice[1])}</Notice>
			{setup.reception !== "open" && <Notice tone="warn">{t("receptionStopped")}</Notice>}
			{state.problem && <ProblemNotice problem={state.problem} />}
			{way === "live" && setup.isLiveMock && <Notice title={t("modelMockTitle")}>{t("modelMockBody")}</Notice>}
			<div className="flex flex-col gap-1.5">
				<p className="text-body font-semibold">{t("callerNumber")}</p>
				<ChipGroup
					label={t("callerNumber")}
					value={caller}
					onChange={setCaller}
					options={[
						{ value: "shown", label: t("withNumber") },
						{ value: "hidden", label: t("withoutNumber") },
					]}
				/>
			</div>
			{caller === "shown" && (
				<Field label={t("numberLabel")} hint={t("numberHint")} error={hasError ? t("numberError") : null}>
					<Input
						type="tel"
						inputMode="tel"
						autoComplete="off"
						className="max-w-60"
						value={phone}
						onChange={(event) => {
							setPhone(event.target.value);
							setHasError(false);
						}}
					/>
				</Field>
			)}
			<div className="flex flex-col gap-1.5">
				<p className="text-body font-semibold">{t("talkBy")}</p>
				<ChipGroup
					label={t("talkBy")}
					value={way}
					onChange={setWay}
					options={[
						...(hasLive
							? [
									{
										value: "live" as const,
										label: limit ? `${t("byModel")}（${limit}）` : t("byModel"),
										disabledReason: limit,
									},
								]
							: []),
						{
							value: "voice",
							label: hasMicrophone ? t("byVoice") : `${t("byVoice")}（${t("voiceUnavailable")}）`,
							disabledReason: hasMicrophone ? undefined : t("voiceUnavailable"),
						},
						{ value: "text", label: t("byText") },
					]}
				/>
				{way === "voice" && <p className="text-note text-ink-3">{t("voiceNote")}</p>}
				{way === "live" && <p className="text-note text-ink-3">{t("modelNote")}</p>}
			</div>
			<div>
				<Button
					type="submit"
					variant="primary"
					size="l"
					isBusy={state.phase === "connecting"}
					icon={<Phone aria-hidden className="size-5" />}>
					{state.phase === "connecting" ? t("connecting") : t("startCall")}
				</Button>
			</div>
		</form>
	);
}

const PROBLEMS = {
	start_failed: "problemStart",
	send_failed: "problemSend",
	end_failed: "problemEnd",
	offline: "problemOffline",
	moved_on: "problemMovedOn",
	model_unavailable: "problemModel",
	limit_reached: "problemLimit",
	blocked: "problemBlocked",
	no_microphone: "problemNoMicrophone",
	unavailable: "problemUnavailable",
} as const satisfies Record<Problem, string>;

function ProblemNotice({ problem, onRetry }: { problem: Problem; onRetry?: () => void }) {
	const t = useT(voiceMessages);
	return (
		<div role="alert">
			<Notice tone="warn" action={onRetry && <Button onClick={onRetry}>{t("retry")}</Button>}>
				{t(PROBLEMS[problem])}
			</Notice>
		</div>
	);
}

// ---- 話している間 ----

const PHASES = {
	speaking: "speaking",
	listening: "listening",
	waiting: "waiting",
	thinking: "thinking",
	connecting: "connecting",
} as const;
const EXAMPLES = ["exampleBook", "exampleHours", "exampleChange", "exampleHuman"] as const;

function Talk({ conversation, state }: { conversation: Conversation; state: ConversationState }) {
	const t = useT(voiceMessages);
	const { phase, call, problem, pendingText, isVoice } = state;
	if (!call) return null;
	return (
		<div className="flex flex-col gap-4">
			<Transcript
				turns={call.turns}
				pendingText={pendingText}
				isLive
				className="max-h-[max(200px,calc(100dvh-420px))] overflow-y-auto pr-1 max-md:max-h-[max(200px,calc(100dvh-530px))]"
			/>
			{problem && (
				<ProblemNotice problem={problem} onRetry={conversation.canRetry ? () => conversation.retry() : undefined} />
			)}
			<div className="flex min-h-tap flex-wrap items-center justify-between gap-2">
				<p role="status" className="flex items-center gap-2 text-body font-semibold">
					{phase === "listening" && <Mic aria-hidden className="size-5 text-danger" />}
					{phase !== "ready" && phase !== "ended" && t(PHASES[phase])}
				</p>
				{phase === "speaking" && <Button onClick={() => conversation.cutIn()}>{t("cutIn")}</Button>}
			</div>
			<TypeForm conversation={conversation} isBusy={phase === "thinking"} />
			{call.turns.length <= 1 && phase !== "thinking" && (
				<div className="flex flex-col gap-1">
					<p className="text-note text-ink-3">{t("examples")}</p>
					<div className="flex flex-wrap gap-2">
						{EXAMPLES.map((key) => (
							<Button key={key} onClick={() => conversation.type(t(key))}>
								{t(key)}
							</Button>
						))}
					</div>
				</div>
			)}
			<div className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-3">
				{canListen() ? (
					<Button variant="quiet" onClick={() => conversation.setVoice(!isVoice)}>
						{isVoice ? t("switchToText") : t("switchToVoice")}
					</Button>
				) : (
					<span />
				)}
				<Button
					variant="danger"
					icon={<PhoneOff aria-hidden className="size-5" />}
					onClick={() => void conversation.hangUp()}>
					{t("hangUp")}
				</Button>
			</div>
		</div>
	);
}

/** 音声モデルとの通話。話すだけで進む。さえぎるのも、話し始めるだけ */
function LiveTalk({ conversation, state }: { conversation: LiveConversation; state: ConversationState }) {
	const t = useT(voiceMessages);
	const { phase, call, problem } = state;
	return (
		<div className="flex flex-col gap-4">
			<Transcript
				turns={call?.turns ?? []}
				isLive
				className="max-h-[max(200px,calc(100dvh-360px))] overflow-y-auto pr-1 max-md:max-h-[max(200px,calc(100dvh-470px))]"
			/>
			{problem && <ProblemNotice problem={problem} />}
			<div className="flex min-h-tap flex-wrap items-center justify-between gap-2 border-t border-line pt-3">
				<p role="status" className="flex items-center gap-2 text-body font-semibold">
					{phase === "listening" && <Mic aria-hidden className="size-5 text-danger" />}
					{phase !== "ready" && phase !== "ended" && t(phase === "thinking" ? "ending" : PHASES[phase])}
				</p>
				<Button
					variant="danger"
					isBusy={phase === "thinking"}
					icon={<PhoneOff aria-hidden className="size-5" />}
					onClick={() => void conversation.hangUp()}>
					{t("hangUp")}
				</Button>
			</div>
		</div>
	);
}

function TypeForm({ conversation, isBusy }: { conversation: Conversation; isBusy: boolean }) {
	const t = useT(voiceMessages);
	const [text, setText] = useState("");
	const send = (event: FormEvent) => {
		event.preventDefault();
		if (isBusy || !text.trim()) return;
		conversation.type(text);
		setText("");
	};
	return (
		<form onSubmit={send} className="flex items-center gap-2">
			<Input
				aria-label={t("inputLabel")}
				placeholder={t("inputPlaceholder")}
				value={text}
				maxLength={500}
				autoComplete="off"
				enterKeyHint="send"
				className="min-w-0 flex-1"
				onChange={(event) => setText(event.target.value)}
			/>
			<Button type="submit" variant="primary" isBusy={isBusy}>
				{t("send")}
			</Button>
		</form>
	);
}

function Ended({ state, onCallAgain }: { state: ConversationState; onCallAgain: () => void }) {
	const t = useT(voiceMessages);
	const { store } = useStore();
	const call = state.call!;
	return (
		<div className="flex flex-col">
			<Section title={t("ended")} aside={<OutcomeBadge call={call} />}>
				<CallResults call={call} />
				{call.outcome === "transferred" && <p className="text-note text-ink-3">{t("transferMock")}</p>}
				<div className="flex flex-wrap gap-2 pt-1">
					<Button variant="primary" onClick={onCallAgain}>
						{t("callAgain")}
					</Button>
					<LinkButton to={`/app/${store.id}/calls/${call.id}`}>{t("seeRecord")}</LinkButton>
				</div>
			</Section>
			<Section title={t("rate")}>
				<RatingForm key={call.id} call={call} />
			</Section>
			<Section title={t("transcript")}>
				<Transcript turns={call.turns} />
			</Section>
		</div>
	);
}

// ---- 右側（控えと台帳） ----

function LedgerSide({ state: { call, phase } }: { state: ConversationState }) {
	const t = useT(voiceMessages);
	const { store } = useStore();
	const today = useToday();
	const nowMs = useNow();
	const ledger = useLedger();
	const facts = useDraftFacts(call?.draft ?? null);
	const written = call?.written.at(-1);
	const date = call?.draft?.serviceDate ?? written?.serviceDate ?? today;
	const { state, error } = useLedgerDay(date);
	const [pressedId, setPressedId] = useState<string | null>(null);
	/** この通話で押さえた・登録した予約 */
	const newId = call?.draft?.holdReservationId ?? written?.reservationId ?? null;
	const selectedId = newId ?? pressedId;
	const heldUntilMs = call?.draft?.holdExpiresMs;
	const boxRef = useRef<HTMLDivElement>(null);
	useShowCard(boxRef, newId, Boolean(newId && state?.reservations[newId]));
	return (
		<div className="flex min-w-0 flex-col">
			{phase !== "ready" && phase !== "ended" && (
				<Section title={t("draftTitle")}>
					{facts.length > 0 ? <Facts items={facts} /> : <p className="text-body text-ink-3">{t("draftEmpty")}</p>}
					{heldUntilMs && (
						<p className="text-note text-ink-3">
							{/* 数分後の期限なので、営業日の «28:29» ではなく時計の時刻で出す */}
							{t("heldUntil", { time: formatTime(heldUntilMs, store.timeZone, 24) })}
						</p>
					)}
				</Section>
			)}
			<Section title={t("ledgerOf", { date: formatDate(date) })}>
				{state ? (
					<div ref={boxRef} className="h-[max(420px,calc(100dvh-340px))] overflow-hidden rounded-m border border-line">
						<Timeline
							key={date}
							state={state}
							nowMs={date === today ? nowMs : null}
							slotWidth={24}
							selectedId={selectedId}
							onOpen={setPressedId}
						/>
					</div>
				) : error ? (
					<ErrorState error={error} onRetry={() => void ledger.load(date)} />
				) : (
					<SkeletonRows count={5} />
				)}
			</Section>
		</div>
	);
}
