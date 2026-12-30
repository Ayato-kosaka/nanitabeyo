import type { Slot } from "@shared/domain/availability";
import type { LedgerState, WaitlistEntry } from "@shared/domain/ledger/types";
import { Ellipsis, Phone } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import { cx } from "../../../lib/cx";
import { useT } from "../../../lib/i18n";
import { formatPhone } from "../../../lib/phone";
import { useStore } from "../../../lib/store";
import { formatTime } from "../../../lib/time";
import { useSyncStatus } from "../../../offline";
import { Button, EmptyState, IconButton, List, LinkButton, Menu, Switch, Tabs, type MenuItem } from "../../../ui";
import { useComputed } from "../compute/useComputed";
import { minutesUntil } from "../floor";
import { idsIn, kindOf } from "../../inbox/sections";
import { ledgerMessages } from "../messages";
import { useLedgerActions } from "../useLedgerActions";
import { SeatNowSheet } from "../walkin/SeatNowSheet";
import { cancellationsOf, closedOf, ESTIMATE_LIMIT, queueOf, type WaitEstimate } from "./estimate";
import { hasEmailOf } from "./email";
import { waitlistMessages } from "./messages";
import { OfferDialog } from "./OfferDialog";
import { WaitlistForm } from "./WaitlistForm";

export type WaitlistKind = WaitlistEntry["kind"];

/** 店頭の順番待ちと、キャンセル待ち。行の右に «次にすること» を 2 つまで出し、残りはメニューに入れる */
export function WaitlistBoard({
	state,
	nowMs,
	isToday,
	kind,
	onKindChange,
	adding,
	onAdd,
}: {
	state: LedgerState;
	nowMs: number;
	isToday: boolean;
	kind: WaitlistKind;
	onKindChange: (kind: WaitlistKind) => void;
	/** 登録の画面を開いているか */
	adding: { partySize?: number } | null;
	onAdd: (adding: { partySize?: number } | null) => void;
}) {
	const t = useT(waitlistMessages);
	const { can } = useStore();
	const { connection } = useSyncStatus();
	const { run } = useLedgerActions(state.serviceDate);
	const [seating, setSeating] = useState<WaitlistEntry | "walk_in" | null>(null);
	const [offering, setOffering] = useState<WaitlistEntry | null>(null);
	const minute = Math.floor(nowMs / 60_000) * 60_000;
	const queue = useMemo(() => queueOf(state), [state]);
	const cancellations = useMemo(() => cancellationsOf(state), [state]);
	const closed = useMemo(() => closedOf(state).filter((entry) => entry.kind === kind), [state, kind]);
	const args = useMemo((): [number] => [minute], [minute]);
	const waits = useComputed("waits", isToday && kind === "walk_in" ? state : null, args);
	const offers = useComputed("offers", kind === "cancellation" ? state : null, args);
	const canWrite = can("reservation:write");
	const rows = kind === "walk_in" ? queue : cancellations;
	const isOpen = state.settings.waitlistEnabled;
	return (
		<>
			<Tabs
				label={t("tabs")}
				value={kind}
				onChange={onKindChange}
				items={[
					{ value: "walk_in", label: t("walkIn"), count: queue.length },
					{ value: "cancellation", label: t("cancellation"), count: cancellations.length },
				]}>
				{kind === "cancellation" && state.settings.webEnabled && can("reception:pause") && (
					<div className="mb-4 max-w-[960px] border-b border-line pb-2">
						<Switch
							label={t("reception")}
							description={t(isOpen ? "receptionOn" : "receptionOff")}
							checked={isOpen}
							disabledReason={connection === "online" ? undefined : t("receptionOffline")}
							onChange={(isOn) =>
								void run(
									{ type: "waitlist.reception", isOn },
									{ done: t(isOn ? "receptionOnDone" : "receptionOffDone") },
								)
							}
						/>
					</div>
				)}
				{rows.length === 0 ? (
					<EmptyState
						title={t(kind === "walk_in" ? "emptyWalkIn" : "emptyCancellation")}
						body={kind === "walk_in" ? (isToday ? t("emptyWalkInBody") : t("otherDay")) : t("emptyCancellationBody")}
					/>
				) : (
					// 幅の広い画面で、お名前と操作のボタンが離れすぎないようにする
					<div className="max-w-[960px]">
						<List label={t(kind === "walk_in" ? "walkIn" : "cancellation")}>
							{rows.map((entry, index) => (
								<EntryRow
									key={entry.id}
									state={state}
									entry={entry}
									nowMs={minute}
									isToday={isToday}
									estimate={waits.answer?.result.get(entry.id) ?? (index < ESTIMATE_LIMIT ? "checking" : null)}
									slots={offers.answer?.result.get(entry.id) ?? null}
									canWrite={canWrite}
									onSeat={() => setSeating(entry)}
									onOffer={() => setOffering(entry)}
								/>
							))}
						</List>
					</div>
				)}
				{closed.length > 0 && <ClosedList state={state} entries={closed} />}
			</Tabs>
			{adding && canWrite && (
				<WaitlistForm
					key={kind}
					state={state}
					nowMs={nowMs}
					kind={kind}
					partySize={adding.partySize}
					onClose={() => onAdd(null)}
					onSeatNow={() => {
						onAdd(null);
						setSeating("walk_in");
					}}
				/>
			)}
			{seating && (
				<SeatNowSheet
					state={state}
					nowMs={nowMs}
					entry={seating === "walk_in" ? null : seating}
					onClose={() => setSeating(null)}
					onQueue={(partySize) => {
						setSeating(null);
						onAdd({ partySize });
					}}
				/>
			)}
			{offering && <OfferDialog state={state} entry={offering} nowMs={nowMs} onClose={() => setOffering(null)} />}
		</>
	);
}

function EntryRow({
	state,
	entry,
	nowMs,
	isToday,
	estimate,
	slots: found,
	canWrite,
	onSeat,
	onOffer,
}: {
	state: LedgerState;
	entry: WaitlistEntry;
	nowMs: number;
	isToday: boolean;
	/** checking = 計算中 / null = 前の組が多く、見込みを出さない */
	estimate: WaitEstimate | "checking" | null;
	/** 確保できる時刻。計算が終わるまで null */
	slots: readonly Slot[] | null;
	canWrite: boolean;
	onSeat: () => void;
	onOffer: () => void;
}) {
	const t = useT(waitlistMessages);
	const shared = useT(ledgerMessages);
	const { can, isDemo } = useStore();
	const { connection } = useSyncStatus();
	const { run } = useLedgerActions(state.serviceDate);
	const time = (ms: number) => formatTime(ms, state.timeZone, state.settings.dayEndHour);
	const isWalkIn = entry.kind === "walk_in";
	const isCalled = entry.status === "notified";
	const name = shared("nameSuffix", { name: entry.guestName });
	const who = entry.ticketNo === null ? name : `${t("ticket", { no: String(entry.ticketNo) })} ${name}`;
	const slots = found ?? [];
	const canReadContact = can("guest:read_contact");
	const hasEmail = hasEmailOf(entry, canReadContact);
	const phone = canReadContact ? entry.guestPhoneE164 : null;
	// 呼び出し・空席の案内をしたが、通知が届かないお客様か。空席の案内は、アプリ内通知で知らせている場合があるため、
	// API が登録した案件で判断する（店頭の順番待ちと、通知を送信しないお試しには、案件が無い）
	const isCallNeeded =
		isCalled &&
		(isWalkIn || isDemo
			? hasEmail === false
			: Object.values(state.inbox).some(
					(item) =>
						item.status === "open" &&
						kindOf(item) === "call_guest" &&
						idsIn(item.payload, "waitlistIds").includes(entry.id),
				));
	const held = entry.reservationId ? state.reservations[entry.reservationId] : undefined;
	const waited = Math.max(0, minutesUntil(nowMs, entry.createdMs));
	const seatType = state.seatTypes.find((seat) => seat.id === entry.seatTypeId);
	const call = () =>
		void run(
			{ type: "waitlist.notify", id: entry.id },
			{
				done: t(
					hasEmail === null
						? "calledMaybe"
						: !hasEmail
							? "called1"
							: connection === "online"
								? "calledSend"
								: "calledSendLater",
					{ who },
				),
			},
		);
	const facts = [
		isWalkIn
			? waited === 0
				? t("waitedNew")
				: t("waited", { n: waited })
			: entry.desiredFromMs !== null && entry.desiredToMs !== null
				? t("desired", { from: time(entry.desiredFromMs), to: time(entry.desiredToMs) })
				: t("desiredAny"),
		seatType && t("seatType", { name: seatType.name }),
	].filter(Boolean);
	const more: MenuItem[] = [
		...(phone && !isCallNeeded
			? [
					{
						key: "phone",
						label: t("phone", { phone: formatPhone(phone) }),
						onSelect: () => location.assign(`tel:${phone}`),
					},
				]
			: []),
		...(isWalkIn && isCalled ? [{ key: "again", label: t("callAgain"), onSelect: call }] : []),
		...(held && isCalled ? [{ key: "offer", label: t("offer"), onSelect: onOffer }] : []),
		{
			key: "leave",
			label: t("leave"),
			isDanger: true,
			onSelect: () => void run({ type: "waitlist.close", id: entry.id, status: "left" }, { done: t("left", { who }) }),
		},
	];
	const hasStep = isWalkIn ? isToday : isCalled ? held !== undefined || (isCallNeeded && phone) : slots.length > 0;
	return (
		<li
			data-testid="waitlist-row"
			className={cx(
				"grid items-center gap-x-4 gap-y-2 py-3 md:grid-cols-[auto_1fr_auto]",
				// スマートフォンでは、ボタンがあるときだけ下の段に送る
				hasStep ? "grid-cols-[auto_1fr]" : "grid-cols-[auto_1fr_auto]",
			)}>
			<span
				className={cx(
					"text-center font-bold",
					isWalkIn ? "min-w-14 text-title leading-none" : "min-w-11 text-section",
				)}>
				{isWalkIn ? (
					<>
						<span className="sr-only">{t("ticket", { no: String(entry.ticketNo ?? "") })}</span>
						<span aria-hidden>{entry.ticketNo}</span>
					</>
				) : (
					shared("party", { n: entry.partySize })
				)}
			</span>
			<span className="min-w-0">
				<span className="block font-bold [overflow-wrap:anywhere]">
					{name}
					{isWalkIn && <span className="ml-2 whitespace-nowrap">{shared("party", { n: entry.partySize })}</span>}
				</span>
				<span className="block text-note text-ink-3">{facts.join("・")}</span>
				{noteOf()}
				{isCallNeeded && (
					<span className="block text-note text-ink-2">
						{t(isWalkIn ? "walkInNoEmail" : canReadContact && !phone ? "noEmailNoPhone" : "noEmail")}
					</span>
				)}
				{isWalkIn && isCalled && hasEmail && !isDemo && (
					<span className="block text-note text-ink-2">{t("walkInEmail")}</span>
				)}
			</span>
			{canWrite && (
				<span className={cx("flex items-center justify-end gap-2", hasStep && "max-md:col-span-2")}>
					{isCallNeeded && phone && (
						<Button icon={<Phone aria-hidden className="size-5" />} onClick={() => location.assign(`tel:${phone}`)}>
							{t("phoneNow")}
						</Button>
					)}
					{isWalkIn && isToday && (
						<>
							{!isCalled && <Button onClick={call}>{t("call")}</Button>}
							<Button onClick={onSeat}>{t("seat")}</Button>
						</>
					)}
					{!isWalkIn && !isCalled && slots.length > 0 && <Button onClick={onOffer}>{t("offer")}</Button>}
					{!isWalkIn && isCalled && held && (
						<Button
							onClick={() => void run({ type: "waitlist.accept", id: entry.id }, { done: t("accepted", { who }) })}>
							{t("accept")}
						</Button>
					)}
					<Menu
						label={t("more")}
						align="end"
						groups={[{ items: more }]}
						trigger={
							<IconButton label={`${who} ${t("more")}`}>
								<Ellipsis aria-hidden className="size-5" />
							</IconButton>
						}
					/>
				</span>
			)}
		</li>
	);

	function noteOf(): ReactNode {
		const strong = "block text-note font-semibold";
		if (isCalled) {
			return (
				<span className={cx(strong, "text-warn")}>
					{held
						? t("offered", { time: time(held.startMs), until: time(entry.offerExpiresMs ?? nowMs) })
						: t("called", {
								time: time(entry.notifiedMs ?? nowMs),
								n: Math.max(0, minutesUntil(nowMs, entry.notifiedMs ?? nowMs)),
							})}
					{!held && entry.offerExpiresMs !== null && (
						<span className="block font-normal text-ink-3">{t("autoClose", { time: time(entry.offerExpiresMs) })}</span>
					)}
				</span>
			);
		}
		if (isWalkIn) {
			if (!isToday) return null;
			if (!estimate) return <span className="block text-note text-ink-3">{t("later")}</span>;
			if (estimate === "checking") return <span className="block text-note text-ink-3">{t("checking")}</span>;
			return (
				<span className={cx(strong, estimate.kind === "now" ? "text-ok" : "text-ink-2")}>
					{estimate.kind === "now"
						? t("now")
						: estimate.kind === "at"
							? t("at", { time: time(estimate.ms) })
							: t("none")}
				</span>
			);
		}
		if (slots.length === 0) {
			return <span className="block text-note text-ink-3">{t(found ? "openNone" : "checking")}</span>;
		}
		return (
			<span className={cx(strong, "text-ok")}>
				{t("openAt", {
					times: slots
						.slice(0, 3)
						.map((slot) => time(slot.startMs))
						.join("・"),
				})}
				{slots.length > 3 && ` ${t("openMore", { n: slots.length - 3 })}`}
			</span>
		);
	}
}

/** 案内が終わった分。呼び間違いや «さっきの方» を確認するときだけ開く */
function ClosedList({ state, entries }: { state: LedgerState; entries: readonly WaitlistEntry[] }) {
	const t = useT(waitlistMessages);
	const shared = useT(ledgerMessages);
	const { store } = useStore();
	const text = {
		seated: t("statusSeated"),
		booked: t("statusBooked"),
		left: t("statusLeft"),
		expired: t("statusExpired"),
		waiting: "",
		notified: "",
	};
	return (
		<details className="group mt-6">
			<summary className="inline-flex min-h-tap cursor-pointer items-center font-semibold text-ink-2">
				{t("closed", { n: entries.length })}
			</summary>
			<List>
				{entries.map((entry) => (
					<li key={entry.id} className="flex min-h-12 flex-wrap items-center gap-x-4 gap-y-1 py-2 text-ink-2">
						<span className="w-14 text-center font-bold">{entry.ticketNo ?? ""}</span>
						<span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
							{shared("nameSuffix", { name: entry.guestName })} {shared("party", { n: entry.partySize })}
						</span>
						<span className="text-note">{text[entry.status]}</span>
						{entry.reservationId && state.reservations[entry.reservationId] && (
							<LinkButton
								variant="quiet"
								to={`/app/${store.id}/reservations/${entry.reservationId}?date=${state.serviceDate}`}>
								{t("openReservation")}
							</LinkButton>
						)}
					</li>
				))}
			</List>
		</details>
	);
}
