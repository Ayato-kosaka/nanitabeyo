import type { VoiceCall } from "@shared/contracts/voice";
import { toServiceTime } from "@shared/domain/serviceDate";
import { isApiError } from "../../lib/api";
import { useT } from "../../lib/i18n";
import { formatPhone } from "../../lib/phone";
import { useStore } from "../../lib/store";
import { formatDate } from "../../lib/time";
import { Badge, EmptyState, ErrorState, Facts, LinkButton, Page, Section, SkeletonRows } from "../../ui";
import { useVoiceCall } from "./api";
import { CallResults, Confidence, Corrections, OutcomeBadge, Transcript } from "./call-parts";
import { purposeMessages, voiceMessages } from "./messages";
import { LockedTranscript } from "./LockedTranscript";
import { RatingForm } from "./RatingForm";
import { useCallTime } from "./useCallTime";

export function CallDetail({ callId }: { callId: string }) {
	const t = useT(voiceMessages);
	const { store } = useStore();
	const call = useVoiceCall(store.id, callId);
	const list = `/app/${store.id}/calls`;
	const isMissing = isApiError(call.error) && call.error.kind === "not_found";
	return (
		<Page title={t("call")} backTo={{ to: list, label: t("backToCalls") }}>
			{call.data ? (
				<Loaded key={call.data.id} call={call.data} />
			) : isMissing ? (
				<EmptyState
					title={t("notFound")}
					body={t("notFoundBody")}
					action={<LinkButton to={list}>{t("openCalls")}</LinkButton>}
				/>
			) : call.isError ? (
				<ErrorState error={call.error} onRetry={() => void call.refetch()} />
			) : (
				<SkeletonRows />
			)}
		</Page>
	);
}

function Loaded({ call }: { call: VoiceCall }) {
	const t = useT(voiceMessages);
	const purpose = useT(purposeMessages);
	const { store, can } = useStore();
	const callTime = useCallTime();
	const dateOf = (ms: number) => formatDate(toServiceTime(new Date(ms), store.timeZone, store.dayEndHour).serviceDate);
	const caller =
		call.isPurged || !can("guest:read_contact")
			? t("callerNotShown")
			: call.callerPhoneE164
				? formatPhone(call.callerPhoneE164)
				: t("hiddenCaller");
	const seconds = call.endedMs === null ? null : Math.max(1, Math.round((call.endedMs - call.startedMs) / 1000));
	return (
		<div className="grid gap-x-4 gap-y-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,420px)]">
			<div className="flex min-w-0 flex-col gap-5 lg:order-2">
				<Section>
					<Facts
						items={[
							{
								label: t("outcome"),
								value: (
									<span className="flex flex-wrap gap-1.5">
										<OutcomeBadge call={call} />
										{call.isDryRun && <Badge>{t("dryRun")}</Badge>}
									</span>
								),
							},
							{ label: t("at"), value: callTime(call.startedMs) },
							{ label: t("purpose"), value: call.purpose ? purpose(call.purpose) : t("noPurpose") },
							{ label: t("caller"), value: caller },
							...(call.summary ? [{ label: t("summary"), value: call.summary }] : []),
							...(call.confidence ? [{ label: t("confidence"), value: <Confidence call={call} /> }] : []),
							...(seconds === null
								? []
								: [{ label: t("length"), value: t("lengthValue", { m: Math.floor(seconds / 60), s: seconds % 60 }) }]),
							...(call.purgeAfterMs === null
								? []
								: [{ label: t("keepUntil"), value: t("keepUntilValue", { date: dateOf(call.purgeAfterMs) }) }]),
						]}
					/>
				</Section>
				<Section>
					<CallResults call={call} />
				</Section>
				{call.corrections.length > 0 && (
					<Section title={t("correctionsTitle")}>
						<Corrections call={call} />
					</Section>
				)}
				{!call.isPurged && call.endedMs !== null && (
					<Section title={t("rate")}>
						<RatingForm call={call} />
					</Section>
				)}
			</div>
			<Section title={t("transcript")}>
				{call.turns.length > 0 ? (
					<Transcript turns={call.turns} />
				) : call.lockedTurnCount > 0 && !call.isPurged ? (
					<LockedTranscript callId={call.id} />
				) : (
					<p className="text-body text-ink-3">{call.isPurged ? t("purged") : t("noTranscript")}</p>
				)}
			</Section>
		</div>
	);
}
