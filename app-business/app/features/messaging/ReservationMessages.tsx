import type { MessageList, MessageRecord } from "@shared/contracts/messaging";
import type { Reservation } from "@shared/domain/ledger/types";
import { Phone } from "lucide-react";
import { useState } from "react";
import { useLocale, useT } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { formatMoment } from "../../lib/time";
import { useToday } from "../../offline";
import { Button, DemoBadge, ErrorState, Facts, Notice, Section, SkeletonRows } from "../../ui";
import { useRead } from "../guests/request";
import { deliveryMessages, messageKindMessages } from "./messages";
import { isNotDelivered, MessageResult } from "./MessageStatus";
import { isResendable, isSendable, nextStepOf } from "./resendable";
import { ResendDialog } from "./ResendDialog";

/** 送信から数分以内に結果が届く。画面を開いたまま待てるように読み直す */
const REFETCH_MS = 30_000;
const SHOWN = 4;
/** 通知をサイトや取り込み元が行う入口（API の isOurGuest と同じ区分） */
const NONE_OF: Partial<Record<Reservation["source"], "noneMedia" | "noneImport">> = {
	site_controller: "noneMedia",
	import: "noneImport",
};

/** 予約 1 件の通知。最後の 1 通が未達なら、必要な対応を先に表示する */
export function ReservationMessages({ row, nowMs }: { row: Reservation; nowMs: number }) {
	const t = useT(deliveryMessages);
	const kind = useT(messageKindMessages);
	const { can } = useStore();
	const [isSending, setIsSending] = useState(false);
	const [isAll, setIsAll] = useState(false);
	const query = useRead<MessageList>("messages", "/messages", {
		query: { reservationId: row.id, limit: 50 },
		refetchMs: REFETCH_MS,
	});
	const items = query.data?.items ?? [];
	const [last] = items;
	const canSend = can("reservation:write") && isSendable(row, nowMs);
	const failed = last && isNotDelivered(last) ? last : null;
	const canFix = canSend && (!failed || isResendable(failed.kind));
	// 店頭で受け付けたお客様には、送信するものが無い
	if (row.source === "walk_in" && items.length === 0) return null;
	return (
		<Section
			title={t("title")}
			aside={
				query.data &&
				!failed &&
				canFix && <Button onClick={() => setIsSending(true)}>{t(last ? "resend" : "send")}</Button>
			}>
			{failed && row.startMs > nowMs && (
				<FailedNotice
					what={kind(failed.kind)}
					phone={row.guestPhoneE164}
					onFix={canFix ? () => setIsSending(true) : null}
				/>
			)}
			<Confirmation row={row} reminder={items.find((item) => item.kind === "reminder") ?? null} />
			{query.isPending ? (
				<SkeletonRows count={2} />
			) : !query.data ? (
				<ErrorState error={query.error} onRetry={() => void query.refetch()} />
			) : items.length === 0 ? (
				<p className="text-ink-3">{t(NONE_OF[row.source] ?? "none")}</p>
			) : (
				<ol data-testid="reservation-messages" className="divide-y divide-line border-y border-line">
					{(isAll ? items : items.slice(0, SHOWN)).map((item) => (
						<Item key={item.id} item={item} />
					))}
				</ol>
			)}
			{!isAll && items.length > SHOWN && (
				<Button onClick={() => setIsAll(true)}>{t("older", { n: items.length - SHOWN })}</Button>
			)}
			{isSending && (
				<ResendDialog
					reservationId={row.id}
					serviceDate={row.serviceDate}
					previous={last ?? null}
					onClose={() => setIsSending(false)}
				/>
			)}
		</Section>
	);
}

/** 来店前の確認への回答 */
function Confirmation({ row, reminder }: { row: Reservation; reminder: MessageRecord | null }) {
	const t = useT(deliveryMessages);
	const at = useMoment();
	if (row.guestConfirmedMs === null && !reminder && row.status !== "confirmed") return null;
	const value =
		row.guestConfirmedMs !== null
			? t("confirmedAt", { at: at(row.guestConfirmedMs) })
			: !reminder
				? t("notSentYet")
				: t(isNotDelivered(reminder) ? "unansweredFailed" : "unanswered");
	return <Facts items={[{ label: t("confirmation"), value: <span className="font-bold">{value}</span> }]} />;
}

function FailedNotice({ what, phone, onFix }: { what: string; phone: string | null; onFix: (() => void) | null }) {
	const t = useT(deliveryMessages);
	return (
		<Notice
			tone="danger"
			title={t("failedTitle", { what })}
			action={
				<div className="flex flex-wrap gap-2">
					{phone && (
						<Button icon={<Phone aria-hidden className="size-5" />} onClick={() => location.assign(`tel:${phone}`)}>
							{t("call")}
						</Button>
					)}
					{onFix && <Button onClick={onFix}>{t("fix")}</Button>}
				</div>
			}>
			<p>{t(nextStepOf(Boolean(phone), onFix !== null))}</p>
		</Notice>
	);
}

function Item({ item }: { item: MessageRecord }) {
	const t = useT(deliveryMessages);
	const kind = useT(messageKindMessages);
	const at = useMoment();
	return (
		<li className="flex flex-col gap-1 py-2.5">
			<div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
				<span className="font-bold">{kind(item.kind)}</span>
				<span className="text-note text-ink-3">{at(item.sentMs ?? item.createdMs)}</span>
			</div>
			<p className="text-note text-ink-2 [overflow-wrap:anywhere]">
				{t(item.channel)} {item.recipient ?? t("noRecipient")}
			</p>
			<div className="flex flex-wrap items-center gap-2">
				<MessageResult message={item} />
				{item.isPractice && <DemoBadge />}
			</div>
		</li>
	);
}

function useMoment() {
	const { store } = useStore();
	const today = useToday();
	const locale = useLocale();
	return (ms: number) => formatMoment(ms, today, store, locale);
}
