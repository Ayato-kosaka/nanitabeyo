import type { InboxEntry, InboxReservation } from "@shared/contracts/inbox";
import type { ReservationAction } from "@shared/domain/reservationStatus";
import { VOICE_FEATURE } from "@shared/domain/voice/feature";
import { Ellipsis, Phone } from "lucide-react";
import { useState } from "react";
import { useT, useLocale } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { formatDateShort, formatMoment, formatTime } from "../../lib/time";
import { useLedger, useNow } from "../../offline";
import { Badge, Button, IconButton, LinkButton, Menu, type BadgeTone, type MenuItem } from "../../ui";
import { sourceMessages, tableNames, useGuestLabel, useLedgerActions } from "../ledger";
import { AssignDialog } from "./AssignDialog";
import { MergeDialog } from "./MergeDialog";
import { deliveryMessages } from "../messaging/messages";
import { failedMessageOf, isResendable, isSendable, nextStepOf } from "../messaging/resendable";
import { ResendDialog } from "../messaging/ResendDialog";
import { inboxMessages, kindMessages } from "./messages";
import { useEntryText } from "./useEntryText";

const TONE: Partial<Record<InboxEntry["kind"], BadgeTone>> = {
	request: "warn",
	delivery_failed: "danger",
	overlap: "danger",
	correction: "danger",
	offline_conflict: "warn",
	duplicate: "warn",
	payment: "warn",
	risk: "warn",
	new: "ok",
	cancelled: "neutral",
};

/** 直す場所が設定の画面にある知らせ */
const CHANNEL = { path: "integrations", label: "channels", permission: "booking_settings:write" } as const;
const POS = { path: "pos", label: "pos", permission: "integration:write" } as const;
const SETTINGS_OF: Partial<Record<string, typeof CHANNEL | typeof POS>> = {
	channel_rejected: CHANNEL,
	channel_unreadable: CHANNEL,
	channel_down: CHANNEL,
	channel_mismatch: CHANNEL,
	pos_webhook_failed: POS,
	table_not_mapped: POS,
};

/** 受付箱の 1 件。何が起きたか → だれのいつの予約か → 押すもの、の順に読める */
export function InboxRow({ entry, today, isOffline }: { entry: InboxEntry; today: string; isOffline: boolean }) {
	const t = useT(inboxMessages);
	const kind = useT(kindMessages);
	const delivery = useT(deliveryMessages);
	const entryText = useEntryText();
	const locale = useLocale();
	const nowMs = useNow();
	const ledger = useLedger();
	const guestLabel = useGuestLabel();
	const { store, can, canPress, isDemo } = useStore();
	const { reservation } = entry;
	const date = reservation?.serviceDate ?? today;
	const { run } = useLedgerActions(date);
	// 受付箱の項目は、どの日の台帳にも入っている。読み込み済みの本日の台帳で記録する（通信が無くても操作できる）
	const { run: runInbox } = useLedgerActions(today);
	const [open, setOpen] = useState<"merge" | "assign" | "resend" | null>(null);
	const [isAnswering, setIsAnswering] = useState(false);
	const root = `/app/${store.id}`;
	const clock = (ms: number) => formatTime(ms, store.timeZone, store.dayEndHour);
	const text = entryText(entry);
	const isOpen = entry.status === "open";
	const canWrite = can("reservation:write");
	const canOpenCalls = can("voice:read") && store.features.includes(VOICE_FEATURE);

	const resolve = () => void runInbox({ type: "inbox.resolve", id: entry.id }, { done: t("seenDone") });
	const answer = async (row: InboxReservation, action: Extract<ReservationAction, "confirm" | "decline">) => {
		setIsAnswering(true);
		// ほかの日の予約は、その日の台帳を読んでから判定する（卓が残っているかを手元でも確かめるため）
		await ledger.load(date);
		const lockNo = ledger.read(date).state?.reservations[row.id]?.lockNo ?? row.lockNo;
		await run(
			{ type: "reservation.action", id: row.id, action, base: { lockNo } },
			{
				done: (after) => {
					const tables = tableNames(
						after,
						(after.seats[row.id] ?? []).map((seat) => seat.tableId),
					);
					const name = guestLabel(row);
					return action === "decline"
						? t("declined", { name })
						: [t("accepted", { name }), tables].filter(Boolean).join(" ");
				},
			},
		);
		setIsAnswering(false);
	};

	const isAsking = isOpen && entry.kind === "request" && reservation?.status === "requested" && canWrite;
	const isFailed = entry.kind === "delivery_failed";
	const canResend =
		isFailed &&
		canWrite &&
		isResendable(entry.payload.messageKind) &&
		reservation !== null &&
		isSendable(reservation, nowMs);
	const canMerge = entry.kind === "duplicate" && entry.others.length > 0 && canPress("reservation:cancel");
	// 「店舗情報の修正依頼」も同じ種別で届く。グルメサイトとの食い違いとは、開く画面が違う
	const isStoreReport = entry.payload.code === "store_report";
	// 顧客を削除するか、依頼を取り下げると、自動で対応済みになる。確認しただけでは消えない
	const isEraseRequest = entry.payload.code === "guest_erase_requested";
	const settings = SETTINGS_OF[String(entry.payload.code)];
	const link =
		entry.kind === "waitlist" || (isFailed && !reservation && entry.waiting.length > 0)
			? { to: `${root}/waitlist`, label: t("waitlist") }
			: entry.kind === "voice" && typeof entry.payload.callId === "string" && canOpenCalls
				? { to: `${root}/calls/${entry.payload.callId}`, label: t("openCall") }
				: entry.kind === "freeze_confirm"
					? { to: `${root}/seating?date=${String(entry.payload.serviceDate ?? today)}`, label: t("seating") }
					: reservation
						? { to: `${root}/reservations/${reservation.id}?date=${reservation.serviceDate}`, label: t("open1") }
						: isEraseRequest
							? { to: `${root}/guests/${String(entry.payload.guestId)}`, label: t("openGuest") }
							: isStoreReport
								? can("store_profile:write")
									? { to: `${root}/voices?tab=reports`, label: t("openReport") }
									: null
								: settings && can(settings.permission)
									? { to: `${root}/settings/${settings.path}`, label: t(settings.label) }
									: null;
	const phone = reservation?.guestPhoneE164;
	const isCalling = isFailed && phone;

	const more: MenuItem[] = [
		...(isOpen
			? []
			: [
					{
						key: "reopen",
						label: t("reopen"),
						onSelect: () => void runInbox({ type: "inbox.reopen", id: entry.id }, { done: t("reopened") }),
					},
				]),
		...(isOpen && canWrite && !isDemo && !isOffline
			? [{ key: "assign", label: t("assign"), onSelect: () => setOpen("assign") }]
			: []),
		...(phone && !isCalling
			? [
					{
						key: "call",
						label: t("call"),
						icon: <Phone aria-hidden className="size-5" />,
						onSelect: () => location.assign(`tel:${phone}`),
					},
				]
			: []),
	];
	return (
		<li className="flex flex-col gap-3 py-4 lg:flex-row lg:items-start lg:gap-6">
			<div className="flex min-w-0 flex-1 flex-col gap-1.5">
				<p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-note text-ink-3">
					<Badge tone={TONE[entry.kind]}>
						{isStoreReport ? t("storeReport") : isEraseRequest ? t("eraseRequest") : kind(entry.kind)}
					</Badge>
					<Received ms={entry.createdMs} nowMs={nowMs} />
					{reservation && <SourceName reservation={reservation} />}
					{entry.assignee && (
						<span className="font-semibold text-ink-2">{t("assignee", { name: entry.assignee.name })}</span>
					)}
				</p>
				{text && <p className="text-body text-ink">{text}</p>}
				{isOpen && isFailed && (
					<p className="text-body text-ink">
						{delivery(reservation ? nextStepOf(Boolean(phone), canResend) : "failedCall")}
					</p>
				)}
				{reservation && <ReservationLine reservation={reservation} today={today} />}
				{entry.others.map((other) => (
					<ReservationLine key={other.id} reservation={other} today={today} />
				))}
				{entry.waiting.map((wait) => (
					<p key={wait.id} className="flex flex-wrap items-baseline gap-x-3 text-body">
						<span className="font-bold">{guestLabel({ guestName: wait.guestName || null })}</span>
						<span>{formatDateShort(wait.serviceDate, locale)}</span>
						<span>{t("party", { n: wait.partySize })}</span>
						{wait.desiredFromMs !== null && wait.desiredToMs !== null && (
							<span className="text-ink-3">
								{t("wants", { from: clock(wait.desiredFromMs), to: clock(wait.desiredToMs) })}
							</span>
						)}
					</p>
				))}
				{!reservation && entry.reservationId && isOffline && <p className="text-note text-ink-3">{t("otherDay")}</p>}
				{isAsking && reservation?.requestExpiresMs && (
					<Deadline ms={reservation.requestExpiresMs} nowMs={nowMs} today={today} />
				)}
				{!isOpen && entry.handledMs !== null && (
					<p className="text-note text-ink-3">
						{t(entry.handledName ? "handledBy" : "handledBySystem", {
							time: clock(entry.handledMs),
							name: entry.handledName ?? "",
						})}
					</p>
				)}
			</div>
			<div className="flex shrink-0 flex-wrap items-start gap-2 max-lg:[&>*:not([data-quiet])]:flex-1">
				{isAsking && reservation && (
					<>
						<Button isBusy={isAnswering} onClick={() => void answer(reservation, "decline")}>
							{t("decline")}
						</Button>
						<Button isBusy={isAnswering} onClick={() => void answer(reservation, "confirm")}>
							{t("accept")}
						</Button>
					</>
				)}
				{isOpen && isCalling && (
					<Button icon={<Phone aria-hidden className="size-5" />} onClick={() => location.assign(`tel:${phone}`)}>
						{t("call")}
					</Button>
				)}
				{isOpen && canResend && !isOffline && <Button onClick={() => setOpen("resend")}>{delivery("fix")}</Button>}
				{isOpen && canMerge && !isOffline && !isDemo && <Button onClick={() => setOpen("merge")}>{t("merge")}</Button>}
				{link && !isAsking && (
					<LinkButton to={link.to} variant="quiet" className="underline underline-offset-4">
						{link.label}
					</LinkButton>
				)}
				{isOpen && !isAsking && !isEraseRequest && canWrite && <Button onClick={resolve}>{t("seen")}</Button>}
				{more.length > 0 && canWrite && (
					<span data-quiet>
						<Menu
							label={t("others")}
							align="end"
							trigger={
								<IconButton label={t("others")}>
									<Ellipsis aria-hidden className="size-5" />
								</IconButton>
							}
							groups={[{ items: more }]}
						/>
					</span>
				)}
			</div>
			{open === "merge" && <MergeDialog entry={entry} onClose={() => setOpen(null)} />}
			{open === "assign" && <AssignDialog entry={entry} onClose={() => setOpen(null)} />}
			{open === "resend" && reservation && (
				<ResendDialog
					reservationId={reservation.id}
					serviceDate={reservation.serviceDate}
					previous={failedMessageOf(entry.payload)}
					inboxId={entry.id}
					onClose={() => setOpen(null)}
				/>
			)}
		</li>
	);
}

function Received({ ms, nowMs }: { ms: number; nowMs: number }) {
	const t = useT(inboxMessages);
	const locale = useLocale();
	const { store } = useStore();
	const minutes = Math.floor((nowMs - ms) / 60_000);
	const date = new Date(ms).toLocaleDateString("sv-SE", { timeZone: store.timeZone });
	return (
		<time dateTime={new Date(ms).toISOString()}>
			{minutes < 1
				? t("justNow")
				: minutes < 60
					? t("minutesAgo", { n: minutes })
					: `${minutes < 18 * 60 ? "" : `${formatDateShort(date, locale)} `}${formatTime(ms, store.timeZone, 24)}`}
		</time>
	);
}

function SourceName({ reservation }: { reservation: InboxReservation }) {
	const source = useT(sourceMessages);
	return <span>{reservation.sourceMedia ?? source(reservation.source)}</span>;
}

function Deadline({ ms, nowMs, today }: { ms: number; nowMs: number; today: string }) {
	const t = useT(inboxMessages);
	const locale = useLocale();
	const { store } = useStore();
	const minutes = Math.ceil((ms - nowMs) / 60_000);
	return (
		<p className="text-note font-semibold text-warn">
			{minutes <= 0
				? t("replyOver")
				: minutes <= 60
					? t("replyBySoon", { n: minutes })
					: t("replyBy", { time: formatMoment(ms, today, store, locale) })}
		</p>
	);
}

/** 予約の要点。受けるかどうかを、画面を移らずに決められるだけの中身を出す */
export function ReservationLine({ reservation, today }: { reservation: InboxReservation; today: string }) {
	const t = useT(inboxMessages);
	const locale = useLocale();
	const guestLabel = useGuestLabel();
	const { store } = useStore();
	const isActive = ["hold", "requested", "confirmed", "seated", "paid"].includes(reservation.status);
	return (
		<div className="flex flex-col gap-1">
			<p className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 text-section">
				<span className="font-bold [overflow-wrap:anywhere]">{guestLabel(reservation)}</span>
				<span className={isActive ? "font-bold" : "text-ink-3 line-through"}>
					{reservation.serviceDate !== today && `${formatDateShort(reservation.serviceDate, locale)} `}
					{formatTime(reservation.startMs, store.timeZone, store.dayEndHour)}
				</span>
				<span className={isActive ? "font-bold" : "text-ink-3 line-through"}>
					{t("party", { n: reservation.partySize })}
				</span>
				{isActive && (
					<span className="text-body text-ink-2">
						{[
							reservation.tables.length > 0 ? t("table", { name: reservation.tables.join("・") }) : t("noTable"),
							...reservation.courses,
						].join(" / ")}
					</span>
				)}
			</p>
			{reservation.allergies.length > 0 && (
				<p className="text-body font-bold text-allergy">
					{t("allergy")}: {reservation.allergies.join("・")}
				</p>
			)}
			{reservation.guestRequest && (
				<p className="line-clamp-3 max-w-[60ch] text-body whitespace-pre-line text-ink-2">{reservation.guestRequest}</p>
			)}
		</div>
	);
}
