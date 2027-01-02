import type { InboxEntry, InboxReservation } from "@shared/contracts/inbox";
import { CALLBACK } from "@shared/domain/ledger/settled";
import { INBOX_NOTICE_KINDS } from "@shared/domain/ledger/types";
import { VOICE_FEATURE } from "@shared/domain/voice/feature";
import { Ellipsis, Phone } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { cx } from "../../lib/cx";
import { useT, useLocale } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { formatDateShort, formatMoment, formatTime, joinDateTime } from "../../lib/time";
import { useNow } from "../../offline";
import { Badge, Button, IconButton, LinkButton, Menu, TextLink, type MenuItem } from "../../ui";
import { sourceMessages, useGuestLabel, useLedgerActions } from "../ledger";
import { AssignDialog } from "./AssignDialog";
import { toneOf } from "./attention";
import type { InboxGroup } from "./InboxView";
import { Kinds } from "./Kinds";
import { MergeDialog } from "./MergeDialog";
import { deliveryMessages } from "../messaging/messages";
import { failedMessageOf, isResendable, isSendable, nextStepOf } from "../messaging/resendable";
import { ResendDialog } from "../messaging/ResendDialog";
import { inboxMessages, kindMessages } from "./messages";
import { registerPath } from "./registerPath";
import { clashOf, isCallItem, isInHouse, kindOf } from "./sections";
import { useAnswer } from "./useAnswer";
import { useEntryNote, useEntryText } from "./useEntryText";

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

/** 受付管理の 1 行。何が起きたか → だれのいつの予約か → 押すもの、の順に読める */
export function InboxRow({
	group: { attention, entries },
	isTarget,
	today,
	isOffline,
}: {
	group: InboxGroup;
	isTarget: boolean;
	today: string;
	isOffline: boolean;
}) {
	// 操作は先頭の項目で決める。まとめた項目の相手の予約と、統合の操作は、ほかの項目からも出す
	const [entry] = entries;
	const t = useT(inboxMessages);
	const delivery = useT(deliveryMessages);
	const entryText = useEntryText();
	const entryNote = useEntryNote();
	const row = useRef<HTMLLIElement>(null);
	useEffect(() => {
		if (!isTarget) return;
		row.current?.scrollIntoView({ block: "center" });
		row.current?.focus({ preventScroll: true });
	}, [isTarget]);
	const locale = useLocale();
	const nowMs = useNow();
	const guestLabel = useGuestLabel();
	const { store, can, canPress, isDemo } = useStore();
	const { reservation } = entry;
	const date = reservation?.serviceDate ?? today;
	// 受付管理の項目は、どの日の台帳にも入っている。読み込み済みの本日の台帳で記録する（通信が無くても操作できる）
	const { run: runInbox } = useLedgerActions(today);
	const [open, setOpen] = useState<"merge" | "assign" | "resend" | null>(null);
	const { answer, isAnswering } = useAnswer(date);
	const root = `/app/${store.id}`;
	const clock = (ms: number) => formatTime(ms, store.timeZone, store.dayEndHour);
	const texts = [...entries.map((one) => entryText(one, attention?.count)), ...entries.map(entryNote)].filter(
		(text) => text !== null,
	);
	const duplicate = entries.find((one) => one.kind === "duplicate" && one.others.length > 0);
	const others = [...new Map(entries.flatMap((one) => one.others.map((other) => [other.id, other]))).values()];
	const isOpen = entry.status === "open";
	const isNews = (INBOX_NOTICE_KINDS as readonly string[]).includes(entry.kind);
	const kindLabel = useT(kindMessages);
	const canWrite = can("reservation:write");
	const canOpenCalls = can("voice:read") && store.features.includes(VOICE_FEATURE);

	// #2368 «折り返し連絡» は、お客様へ電話したことを記録して対応済みにする。同じ予約のほかの項目とは分けて記録する
	const callbacks = entries.filter((one) => one.payload.code === CALLBACK);
	const toSee = entries.filter((one) => one.payload.code !== CALLBACK);
	const resolve = (items: readonly InboxEntry[], done: "calledBackDone" | "seenDone") => {
		for (const { id } of items) void runInbox({ type: "inbox.resolve", id }, { done: t(done) });
	};

	const isAsking = isOpen && entry.kind === "request" && reservation?.status === "requested" && canWrite;
	const isFailed = entry.kind === "delivery_failed";
	const isCallOnly = kindOf(entry) === "call_guest";
	// メールは未達だが、アプリ内通知で知らせている。電話ではなく、宛先の修正を先に案内する
	const isToldInApp = isFailed && !isCallItem(entry);
	const canResend =
		isFailed &&
		canWrite &&
		isResendable(entry.payload.messageKind) &&
		reservation !== null &&
		isSendable(reservation, nowMs);
	const canMerge = duplicate && canPress("reservation:cancel") && !isOffline && !isDemo;
	const isMergeFirst = isOpen && !!canMerge && entry === duplicate;
	const kind = kindOf(entry);
	// 重複の可能性がある予約に未配席も重なっているときは、統合を先に、卓の選択を次に並べる
	const seatKind = entries.map(kindOf).find((one) => ["unassigned", "overlap", "blocked"].includes(one));
	const ledgerOf = (one: InboxReservation) => `${root}/ledger?date=${one.serviceDate}&r=${one.id}`;
	const clashing = entries.find((one) => kindOf(one) === "overlap");
	const clash = clashing ? clashOf(clashing) : null;
	// どちらの組も着席中のときは、先に来店した組の面を開き、退店を登録する
	const isBothSeated = !!clash && !!reservation && isInHouse(clash.other) && isInHouse(reservation);
	const canSeat = isOpen && reservation && can("seating:write");
	const next =
		isOpen && isBothSeated && canWrite
			? { to: ledgerOf(clash.other), label: t("leave"), name: t("leaveOf", { name: guestLabel(clash.other) }) }
			: canSeat && seatKind === "unassigned"
				? { to: ledgerOf(reservation), label: t("pickTable") }
				: canSeat && seatKind
					? {
							to: ledgerOf(reservation),
							label: t("changeTable"),
							name: t("changeTableOf", { name: guestLabel(reservation) }),
						}
					: isOpen && kind === "unregistered" && canWrite
						? { to: registerPath(store.id, entry, store), label: t("register") }
						: null;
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
	const isCalling = ((isFailed && !isToldInApp) || callbacks.length > 0) && phone;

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
		<li
			ref={row}
			tabIndex={isTarget ? -1 : undefined}
			aria-current={isTarget || undefined}
			className={cx(
				"flex flex-col gap-3 px-[18px] py-4 max-md:px-4 lg:flex-row lg:items-start lg:gap-6",
				isTarget && "bg-link-tint outline-2 -outline-offset-2 outline-link",
			)}>
			<div className="flex min-w-0 flex-1 flex-col gap-1.5">
				<p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-note text-ink-3">
					{!isOpen || isNews ? (
						<Badge>{kindLabel(kind)}</Badge>
					) : isStoreReport || isEraseRequest ? (
						<Badge tone={toneOf(attention)}>{t(isStoreReport ? "storeReport" : "eraseRequest")}</Badge>
					) : (
						<Kinds attention={attention} />
					)}
					<Received ms={entry.createdMs} />
					{reservation && <SourceName reservation={reservation} />}
					{entry.assignee && (
						<span className="font-semibold text-ink-2">{t("assignee", { name: entry.assignee.name })}</span>
					)}
				</p>
				{texts.map((text) => (
					<p key={text} className="text-body text-ink">
						{text}
					</p>
				))}
				{isOpen && isFailed && !isCallOnly && (
					<p className="text-body text-ink">
						{delivery(reservation || isToldInApp ? nextStepOf(Boolean(phone), canResend, isToldInApp) : "failedCall")}
					</p>
				)}
				{reservation && <ReservationLine reservation={reservation} today={today} />}
				{others.map((other) => (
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
						<Button isBusy={isAnswering} className="lg:mr-2" onClick={() => void answer(reservation, "decline")}>
							{t("decline")}
						</Button>
						<Button variant="action" isBusy={isAnswering} onClick={() => void answer(reservation, "confirm")}>
							{t("accept")}
						</Button>
					</>
				)}
				{next && (
					<LinkButton to={next.to} variant={isMergeFirst ? "secondary" : "action"} aria-label={next.name}>
						{next.label}
					</LinkButton>
				)}
				{isOpen && isCalling && (
					<Button
						variant={next || isMergeFirst ? "secondary" : "action"}
						icon={<Phone aria-hidden className="size-5" />}
						onClick={() => location.assign(`tel:${phone}`)}>
						{t("call")}
					</Button>
				)}
				{isOpen && canResend && !isOffline && (
					<Button
						variant={isToldInApp && !next && !isMergeFirst ? "action" : "secondary"}
						onClick={() => setOpen("resend")}>
						{delivery(isCallOnly ? "sendFirst" : "fix")}
					</Button>
				)}
				{isOpen && canMerge && (
					<Button
						variant={isMergeFirst ? "action" : "secondary"}
						className={isMergeFirst ? "order-first" : undefined}
						onClick={() => setOpen("merge")}>
						{t("merge")}
					</Button>
				)}
				{link && !isAsking && (
					<span data-quiet className="flex min-h-tap items-center px-1">
						<TextLink to={link.to}>{link.label}</TextLink>
					</span>
				)}
				{isOpen && callbacks.length > 0 && canWrite && (
					<Button onClick={() => resolve(callbacks, "calledBackDone")}>{t("calledBack")}</Button>
				)}
				{isOpen && !isAsking && !isEraseRequest && toSee.length > 0 && canWrite && (
					<Button onClick={() => resolve(toSee, "seenDone")}>{t("seen")}</Button>
				)}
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
			{open === "merge" && duplicate && <MergeDialog entry={duplicate} onClose={() => setOpen(null)} />}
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

/** 受信した日時。経過時間とは混ぜず、本日は時刻、ほかの日は日付と時刻で書く */
function Received({ ms }: { ms: number }) {
	const t = useT(inboxMessages);
	const locale = useLocale();
	const { store } = useStore();
	const dayOf = (at: number) => new Date(at).toLocaleDateString("sv-SE", { timeZone: store.timeZone });
	const time = formatTime(ms, store.timeZone, 24);
	const isToday = dayOf(ms) === dayOf(useNow());
	return (
		<time dateTime={new Date(ms).toISOString()}>
			{t("received", { time: isToday ? time : joinDateTime(formatDateShort(dayOf(ms), locale), time) })}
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
					{formatMoment(reservation.startMs, today, store, locale)}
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
