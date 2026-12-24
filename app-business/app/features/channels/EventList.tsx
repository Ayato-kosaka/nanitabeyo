import type { ChannelEventRecord, ChannelEventResult, ChannelEvents } from "@shared/contracts/channels";
import { useNavigate } from "react-router";
import { toServiceTime } from "@shared/domain/serviceDate";
import { useT } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { formatTime } from "../../lib/time";
import { Badge, Button, ErrorState, Section, SkeletonRows, Table, type BadgeTone } from "../../ui";
import { useDateText } from "../guests/format";
import { useReadPages } from "../guests/request";
import { channelMessages, reasonMessages, resultMessages } from "./messages";

const TONE: Record<ChannelEventResult, BadgeTone> = {
	received: "warn",
	processed: "ok",
	ignored: "neutral",
	failed: "danger",
};

/** サイトから届いた通知の記録。だれの予約かは台帳で見る */
export function EventList() {
	const t = useT(channelMessages);
	const result = useT(resultMessages);
	const reason = useT(reasonMessages);
	const { store, isDemo } = useStore();
	const navigate = useNavigate();
	const { ofMs } = useDateText();
	const events = useReadPages<ChannelEvents>("channels", "/channels/site-controller/events", { query: { limit: 20 } });
	const rows = events.data?.pages.flatMap((page) => page.items) ?? [];
	const at = (ms: number) => `${ofMs(ms, true)} ${formatTime(ms, store.timeZone, store.dayEndHour)}`;
	const dateOf = (ms: number) => toServiceTime(new Date(ms), store.timeZone, store.dayEndHour).serviceDate;
	return (
		<Section title={t("events")}>
			{events.isPending ? (
				<SkeletonRows count={3} />
			) : !events.data ? (
				<ErrorState error={events.error} onRetry={() => void events.refetch()} />
			) : rows.length === 0 ? (
				<p className="text-body text-ink-3">{t("eventsEmpty")}</p>
			) : (
				<>
					<Table<ChannelEventRecord>
						caption={t("events")}
						rows={rows}
						rowKey={(row) => row.id}
						rowLabel={(row) => `${t("openReservation")} ${at(row.startMs)}`}
						onRowClick={
							isDemo
								? undefined
								: (row) =>
										row.reservationId &&
										void navigate(`/app/${store.id}/reservations/${row.reservationId}?date=${dateOf(row.startMs)}`)
						}
						columns={[
							{
								key: "booking",
								header: t("booking"),
								isTitle: true,
								cell: (row) => (
									<span className="flex flex-col">
										<span>
											{at(row.startMs)} {t("party", { n: row.partySize })}
										</span>
										{row.media && <span className="text-note font-normal text-ink-3">{row.media}</span>}
									</span>
								),
							},
							{
								key: "status",
								header: t("received"),
								cell: (row) => (
									<span>
										{t(row.status === "booked" ? "eventBooked" : "eventCancelled")}
										<span className="ml-2 text-note text-ink-3">{at(row.receivedMs)}</span>
									</span>
								),
							},
							{
								key: "result",
								header: t("result"),
								cell: (row) => (
									<span className="flex flex-wrap items-center gap-2">
										<Badge tone={TONE[row.result]}>{result(row.result)}</Badge>
										{row.reason && <span className="text-note text-ink-3">{reason(row.reason)}</span>}
									</span>
								),
							},
						]}
					/>
					{events.hasNextPage && (
						<Button
							className="self-center"
							isBusy={events.isFetchingNextPage}
							onClick={() => void events.fetchNextPage()}>
							{t("more")}
						</Button>
					)}
				</>
			)}
		</Section>
	);
}
