import type { MessageList, MessageRecord, MessageStatus } from "@shared/contracts/messaging";
import { useState } from "react";
import { useT } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { formatTime } from "../../lib/time";
import {
	Badge,
	Button,
	ChipGroup,
	EmptyState,
	ErrorState,
	Facts,
	LinkButton,
	Sheet,
	showToast,
	SkeletonRows,
	Table,
	type BadgeTone,
} from "../../ui";
import { useGuestLabel } from "../ledger";
import { isResendable, resendKindOf } from "./resendable";
import { useDateText } from "../guests/format";
import { useReadPages, useSend } from "../guests/request";
import {
	languageMessages,
	messageErrorMessages,
	messageKindMessages,
	messageStatusMessages,
	messagingMessages,
} from "./messages";

const TONE: Record<MessageStatus, BadgeTone> = {
	queued: "neutral",
	sent: "ok",
	delivered: "ok",
	bounced: "danger",
	complained: "warn",
	failed: "danger",
	skipped: "warn",
};
const NOT_DELIVERED: readonly MessageStatus[] = ["bounced", "failed", "skipped"];

/** 送った知らせの記録。届いていないものだけに絞れて、1 件ずつ送り直せる */
export function LogTab() {
	const t = useT(messagingMessages);
	const kind = useT(messageKindMessages);
	const status = useT(messageStatusMessages);
	const error = useT(messageErrorMessages);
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
											{[t(row.channel), row.recipient ?? t("noRecipient")].join(" / ")}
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
										<Badge tone={TONE[row.status]}>{status(row.status)}</Badge>
										{row.error && <span className="text-note text-ink-3">{error(row.error)}</span>}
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
			{open && <RecordSheet row={open} when={at(open.sentMs ?? open.createdMs)} onClose={() => setOpenId(null)} />}
		</div>
	);
}

function RecordSheet({ row, when, onClose }: { row: MessageRecord; when: string; onClose: () => void }) {
	const t = useT(messagingMessages);
	const kind = useT(messageKindMessages);
	const status = useT(messageStatusMessages);
	const error = useT(messageErrorMessages);
	const language = useT(languageMessages);
	const guestLabel = useGuestLabel();
	const { store, can } = useStore();
	const { send, isBusy } = useSend("messages");
	const [requestId] = useState(() => crypto.randomUUID());
	const { reservation } = row;
	const canResend = reservation !== null && can("reservation:write") && isResendable(row.kind);
	const resend = async () => {
		const sent = await send("POST", "/messages/send", {
			reservationId: reservation!.id,
			requestId,
			...resendKindOf(row.kind),
		});
		if (sent.ok) {
			showToast({ message: t("resent") });
			onClose();
		}
	};
	return (
		<Sheet
			isOpen
			onClose={onClose}
			title={kind(row.kind)}
			description={when}
			footer={
				reservation && (
					<>
						<LinkButton to={`/app/${store.id}/reservations/${reservation.id}?date=${reservation.serviceDate}`}>
							{t("openReservation")}
						</LinkButton>
						{canResend && (
							<Button variant="primary" isBusy={isBusy} onClick={() => void resend()}>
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
						{ label: t(row.channel), value: row.recipient ?? t("noRecipient") },
						{ label: t("language"), value: language(row.language) },
						{
							label: t("status"),
							value: (
								<span className="flex flex-wrap items-center gap-2">
									<Badge tone={TONE[row.status]}>{status(row.status)}</Badge>
									{row.error && error(row.error)}
								</span>
							),
						},
					]}
				/>
				{row.body === null ? (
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
