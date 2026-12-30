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
import { channelKeyOf, isAppOnly, isNotDelivered, MessageResult } from "./MessageStatus";
import {
	isAppGuestOf,
	isCallNeeded,
	isResendable,
	isSendable,
	isWithoutEmail,
	nextStepOf,
	NONE_OF,
} from "./resendable";
import { ResendDialog } from "./ResendDialog";

/** 送信から数分以内に結果が届く。画面を開いたまま待てるように読み直す */
const REFETCH_MS = 30_000;
const SHOWN = 4;

/** 予約 1 件の通知。メールアドレスの登録が無い予約と、最後の 1 通が未達の予約では、必要な対応を先に表示する */
export function ReservationMessages({
	row,
	nowMs,
	isAddingEmail = false,
}: {
	row: Reservation;
	nowMs: number;
	/** 変更の画面で、メールアドレスを入力した（まだ保存していない） */
	isAddingEmail?: boolean;
}) {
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
	const canReadContact = can("guest:read_contact");
	const hasNoEmail = query.data !== undefined && isWithoutEmail(row, last ?? null, canReadContact);
	const isAppGuest = isAppGuestOf(row, query.data?.isAppGuest) === true;
	const isCalling = query.data !== undefined && isCallNeeded(row, last ?? null, canReadContact, query.data.isAppGuest);
	const isUpcoming = row.startMs > nowMs;
	const phone = row.guestPhoneE164;
	// メールアドレスが無い予約に送信できるのは、メールアドレスを登録できる人だけ
	const canSend = can("reservation:write") && isSendable(row, nowMs) && (!hasNoEmail || canReadContact);
	const failed = last && !hasNoEmail && isNotDelivered(last) ? last : null;
	const canFix = canSend && (!failed || isResendable(failed.kind));
	// 店頭で受け付けたお客様には、送信するものが無い
	if (row.source === "walk_in" && items.length === 0) return null;
	// 登録するものが分かる長い名前のため、見出しの横ではなく、登録が無いことの説明の下に置く
	const addEmail = hasNoEmail && canFix && <Button onClick={() => setIsSending(true)}>{t("sendFirst")}</Button>;
	return (
		<Section
			title={t("title")}
			aside={
				query.data &&
				!failed &&
				canFix &&
				!hasNoEmail && <Button onClick={() => setIsSending(true)}>{t(last ? "resend" : "send")}</Button>
			}>
			{isCalling && isUpcoming && (
				<Notice
					action={
						!isAddingEmail &&
						(phone || addEmail) && (
							<div className="flex flex-wrap gap-2">
								{phone && <CallButton phone={phone} />}
								{addEmail}
							</div>
						)
					}>
					<p>{t(isAddingEmail ? "noEmailYet" : canReadContact && !phone ? "noEmailNoPhone" : "noEmail")}</p>
				</Notice>
			)}
			{isAppGuest && isUpcoming && !failed && (
				<div data-testid="app-guest" className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
					<p className="min-w-0 flex-1 basis-48 text-body text-ink-2">
						{t(hasNoEmail && !isAddingEmail ? "appGuestNoEmail" : "appGuest")}
					</p>
					{phone && <CallLink phone={phone} />}
				</div>
			)}
			{!isCalling && !isAddingEmail && addEmail && <div>{addEmail}</div>}
			{failed && isUpcoming && (
				<FailedNotice
					what={kind(failed.kind)}
					phone={phone}
					isToldInApp={failed.isToldInApp}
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
				: // メールアドレスの登録が無い場合は、送信していないため、未達とは表示しない
					t(
						isNotDelivered(reminder) && !reminder.isToldInApp && reminder.error !== "no_contact"
							? "unansweredFailed"
							: "unanswered",
					);
	return <Facts items={[{ label: t("confirmation"), value: <span className="font-bold">{value}</span> }]} />;
}

function FailedNotice({
	what,
	phone,
	isToldInApp,
	onFix,
}: {
	what: string;
	phone: string | null;
	/** アプリ内では知らせた。電話ではなく、宛先の修正を案内する */
	isToldInApp: boolean;
	onFix: (() => void) | null;
}) {
	const t = useT(deliveryMessages);
	return (
		<Notice
			tone={isToldInApp ? "warn" : "danger"}
			title={t(isToldInApp ? "failedMailTitle" : "failedTitle", { what })}
			action={
				<div className="flex flex-wrap gap-2">
					{phone && !isToldInApp && <CallButton phone={phone} />}
					{onFix && <Button onClick={onFix}>{t("fix")}</Button>}
				</div>
			}>
			<p>{t(nextStepOf(Boolean(phone), onFix !== null, isToldInApp))}</p>
		</Notice>
	);
}

function CallButton({ phone }: { phone: string }) {
	const t = useT(deliveryMessages);
	return (
		<Button icon={<Phone aria-hidden className="size-5" />} onClick={() => location.assign(`tel:${phone}`)}>
			{t("call")}
		</Button>
	);
}

/** 電話での連絡が必須ではないお客様に、急ぎの連絡のために置く */
function CallLink({ phone }: { phone: string }) {
	const t = useT(deliveryMessages);
	return (
		<a
			href={`tel:${phone}`}
			className="inline-flex min-h-tap items-center gap-1.5 text-body font-semibold text-link underline-offset-2 hover-fine:underline">
			<Phone aria-hidden className="size-4" />
			{t("call")}
		</a>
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
			{/* アプリ内通知だけの場合は、下の結果で分かるため、手段を重ねて書かない */}
			{!isAppOnly(item) && (
				<p className="text-note text-ink-2 [overflow-wrap:anywhere]">
					{`${t(channelKeyOf(item))} ${item.recipient ?? t("noRecipient")}`}
				</p>
			)}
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
