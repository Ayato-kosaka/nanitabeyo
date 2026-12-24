import type { VoiceCallSummary } from "@shared/contracts/voice";
import type { VoiceOutcome } from "@shared/domain/voice/types";
import { useState } from "react";
import { useNavigate } from "react-router";
import { useT } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { formatDateShort, formatTime } from "../../lib/time";
import { toServiceTime } from "@shared/domain/serviceDate";
import { Badge, Button, ChipGroup, EmptyState, ErrorState, LinkButton, Page, SkeletonRows, Table } from "../../ui";
import { useVoiceCalls } from "./api";
import { OutcomeBadge } from "./call-parts";
import { purposeMessages, voiceMessages } from "./messages";

const FILTERS = {
	all: [],
	booked: ["booked", "requested", "changed", "cancelled", "waitlisted"],
	message: ["message", "transferred", "error"],
	other: ["info", "sales", "abandoned"],
} as const satisfies Record<string, readonly VoiceOutcome[]>;
type Filter = keyof typeof FILTERS;

/** 店の時間で «12/24（木） 19:05» */
export function useCallTime() {
	const { store } = useStore();
	return (ms: number) => {
		const { serviceDate } = toServiceTime(new Date(ms), store.timeZone, store.dayEndHour);
		return `${formatDateShort(serviceDate)} ${formatTime(ms, store.timeZone, store.dayEndHour)}`;
	};
}

export function CallList() {
	const t = useT(voiceMessages);
	const purpose = useT(purposeMessages);
	const { store } = useStore();
	const navigate = useNavigate();
	const callTime = useCallTime();
	const [filter, setFilter] = useState<Filter>("all");
	const calls = useVoiceCalls(store.id, FILTERS[filter]);
	const rows = calls.data?.pages.flatMap((page) => page.items) ?? [];
	const tryButton = (
		<LinkButton to={`/app/${store.id}/calls/try`} variant="primary">
			{t("tryCall")}
		</LinkButton>
	);
	const isNew = filter === "all" && calls.isSuccess && rows.length === 0;
	const body = (call: VoiceCallSummary) =>
		call.isPurged ? t("purged") : (call.summary ?? <span className="text-ink-3">{t("noSummary")}</span>);

	return (
		<Page
			title={t("calls")}
			lead={t("callsLead")}
			actions={!isNew && tryButton}
			toolbar={
				!isNew && (
					<ChipGroup
						label={t("filter")}
						value={filter}
						onChange={setFilter}
						className="pb-3"
						options={[
							{ value: "all", label: t("all") },
							{ value: "booked", label: t("filterBooked") },
							{ value: "message", label: t("filterMessage") },
							{ value: "other", label: t("filterOther") },
						]}
					/>
				)
			}>
			{calls.isPending ? (
				<SkeletonRows />
			) : calls.isError && rows.length === 0 ? (
				<ErrorState error={calls.error} onRetry={() => void calls.refetch()} />
			) : isNew ? (
				<EmptyState title={t("emptyTitle")} body={t("emptyBody")} action={tryButton} />
			) : (
				<>
					<Table
						caption={t("calls")}
						rows={rows}
						rowKey={(call) => call.id}
						rowLabel={(call) => t("openCall", { at: callTime(call.startedMs) })}
						onRowClick={(call) => void navigate(`/app/${store.id}/calls/${call.id}`)}
						empty={
							<EmptyState
								title={t("emptyFiltered")}
								action={<Button onClick={() => setFilter("all")}>{t("showAll")}</Button>}
							/>
						}
						columns={[
							{
								key: "at",
								header: t("at"),
								isTitle: true,
								width: "160px",
								cell: (call) => <span className="whitespace-nowrap tabular-nums">{callTime(call.startedMs)}</span>,
							},
							{
								key: "outcome",
								header: t("outcome"),
								width: "190px",
								cell: (call) => (
									<span className="flex flex-wrap gap-1.5">
										<OutcomeBadge call={call} />
										{call.isDryRun && <Badge>{t("dryRun")}</Badge>}
									</span>
								),
							},
							{
								key: "purpose",
								header: t("purpose"),
								width: "130px",
								cell: (call) => (call.purpose ? purpose(call.purpose) : t("noPurpose")),
							},
							{
								key: "summary",
								header: t("summary"),
								cell: (call) => <span className="line-clamp-2 text-ink-2 wrap-anywhere">{body(call)}</span>,
							},
						]}
					/>
					{calls.hasNextPage && (
						<div className="flex justify-center pt-4">
							<Button isBusy={calls.isFetchingNextPage} onClick={() => void calls.fetchNextPage()}>
								{t("more")}
							</Button>
						</div>
					)}
				</>
			)}
		</Page>
	);
}
