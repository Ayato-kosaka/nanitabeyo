import type { MessageList, MessageRecord } from "@shared/contracts/messaging";
import { useState } from "react";
import { useT } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { formatTime } from "../../lib/time";
import { useNow } from "../../offline";
import {
	Button,
	ChipGroup,
	DemoBadge,
	EmptyState,
	ErrorState,
	Facts,
	LinkButton,
	Sheet,
	SkeletonRows,
	Table,
} from "../../ui";
import { useGuestLabel } from "../ledger";
import { isResendable } from "./resendable";
import { ResendDialog } from "./ResendDialog";
import { useDateText } from "../guests/format";
import { useReadPages } from "../guests/request";
import { languageMessages, messageKindMessages, messagingMessages } from "./messages";
import { channelKeyOf, isAppOnly, MessageResult, NOT_DELIVERED } from "./MessageStatus";

/** 送った知らせの記録。届いていないものだけに絞れて、1 件ずつ送り直せる */
export function LogTab() {
	const t = useT(messagingMessages);
	const kind = useT(messageKindMessages);
	const guestLabel = useGuestLabel();
	const { store } = useStore();
	const { ofMs } = useDateText();
	const [view, setView] = useState<"all" | "failed">("all");
	const [openId, setOpenId] = useState<string | null>(null);
	const log = useReadPages<MessageList>("messages", "/messages", {
		query: { limit: 50, status: view === "failed" ? NOT_DELIVERED.join(",") : undefined },
		keepsPrevious: true,
	});
	const rows = log.data?.pages.flatMap((page) => page.items) ?? [];
	const at = (ms: number) => `${ofMs(ms, true)} ${formatTime(ms, store.timeZone, store.dayEndHour)}`;
	const open = rows.find((row) => row.id === openId);
	return (
		<div className="flex flex-col gap-4">
			<ChipGroup
				label={t("filter")}
				value={view}
				onChange={setView}
				options={[
					{ value: "all", label: t("all") },
					{ value: "failed", label: t("notDelivered") },
				]}
			/>
			{log.isPending ? (
				<SkeletonRows />
			) : !log.data ? (
				<ErrorState error={log.error} onRetry={() => void log.refetch()} />
			) : rows.length === 0 ? (
				view === "failed" ? (
					<EmptyState title={t("noneFailed")} />
				) : (
					<EmptyState title={t("emptyLog")} body={t("emptyLogBody")} />
				)
			) : (
				<>
					<Table<MessageRecord>
						caption={t("log")}
						rows={rows}
						rowKey={(row) => row.id}
						rowLabel={(row) => `${kind(row.kind)} ${at(row.createdMs)}`}
						onRowClick={(row) => setOpenId(row.id)}
						columns={[
							{ key: "kind", header: t("kinds"), isTitle: true, cell: (row) => kind(row.kind) },
							{
								key: "guest",
								header: t("to"),
								cell: (row) => (
									<span className="flex flex-col">
										{row.reservation && <span>{guestLabel(row.reservation)}</span>}
										<span className="text-note text-ink-3 [overflow-wrap:anywhere]">
											{isAppOnly(row)
												? t("inApp")
												: [t(channelKeyOf(row)), row.recipient ?? t("noRecipient")].join(" / ")}
										</span>
									</span>
								),
							},
							{ key: "at", header: t("when"), width: "184px", cell: (row) => at(row.sentMs ?? row.createdMs) },
							{
								key: "status",
								header: t("status"),
								cell: (row) => (
									<span className="flex flex-wrap items-center gap-2">
										<MessageResult message={row} />
										{row.isPractice && <DemoBadge />}
									</span>
								),
							},
						]}
					/>
					{log.hasNextPage && (
						<Button className="self-center" isBusy={log.isFetchingNextPage} onClick={() => void log.fetchNextPage()}>
							{t("more")}
						</Button>
					)}
				</>
			)}
			{open && <RecordSheet row={open} at={at} onClose={() => setOpenId(null)} />}
		</div>
	);
}

function RecordSheet({ row, at, onClose }: { row: MessageRecord; at: (ms: number) => string; onClose: () => void }) {
	const t = useT(messagingMessages);
	const kind = useT(messageKindMessages);
	const language = useT(languageMessages);
	const guestLabel = useGuestLabel();
	const nowMs = useNow();
	const { store, can } = useStore();
	const [isSending, setIsSending] = useState(false);
	const { reservation } = row;
	const canResend =
		reservation !== null && can("reservation:write") && isResendable(row.kind) && reservation.startMs > nowMs;
	if (reservation && isSending) {
		return (
			<ResendDialog
				reservationId={reservation.id}
				serviceDate={reservation.serviceDate}
				previous={row}
				onClose={onClose}
			/>
		);
	}
	return (
		<Sheet
			isOpen
			onClose={onClose}
			title={kind(row.kind)}
			description={at(row.sentMs ?? row.createdMs)}
			footer={
				reservation && (
					<>
						<LinkButton to={`/app/${store.id}/reservations/${reservation.id}?date=${reservation.serviceDate}`}>
							{t("openReservation")}
						</LinkButton>
						{canResend && (
							<Button variant="primary" onClick={() => setIsSending(true)}>
								{t("resend")}
							</Button>
						)}
					</>
				)
			}>
			<div className="flex flex-col gap-5">
				<Facts
					items={[
						...(reservation ? [{ label: t("to"), value: guestLabel(reservation) }] : []),
						...(isAppOnly(row) ? [] : [{ label: t(channelKeyOf(row)), value: row.recipient ?? t("noRecipient") }]),
						{ label: t("language"), value: language(row.language) },
						{
							label: t("status"),
							value: <MessageResult message={row} />,
						},
						...(row.resultMs === null ? [] : [{ label: t("resultAt"), value: at(row.resultMs) }]),
						...(row.isPractice ? [{ label: t("sending"), value: t("practiceRecord") }] : []),
					]}
				/>
				{/* 送信しなかった通知には、送信した文が無い */}
				{row.status === "skipped" ? null : row.body === null ? (
					<p className="text-body text-ink-3">{t("hiddenBody")}</p>
				) : (
					<div
						lang={row.language}
						className="flex flex-col gap-3 rounded-l border border-line-strong bg-surface-2 p-4 [overflow-wrap:anywhere]">
						{row.subject && <p className="border-b border-line-strong pb-3 text-body font-bold">{row.subject}</p>}
						<p className="text-body whitespace-pre-line">{row.body}</p>
					</div>
				)}
			</div>
		</Sheet>
	);
}
