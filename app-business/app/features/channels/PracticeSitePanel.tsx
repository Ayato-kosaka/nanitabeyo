import type { PracticeSite, PracticeSiteBooking, PracticeSiteInput } from "@shared/contracts/channels";
import { addDays, toInstant, toServiceTime } from "@shared/domain/serviceDate";
import { useState } from "react";
import { Link } from "react-router";
import { useT } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { formatTime } from "../../lib/time";
import { useToday } from "../../offline";
import {
	Badge,
	Button,
	Checkbox,
	ConfirmDialog,
	DateField,
	ErrorState,
	Field,
	FormStack,
	Input,
	Section,
	Select,
	Sheet,
	showToast,
	SkeletonRows,
	Stepper,
	Switch,
	Textarea,
	TimeField,
} from "../../ui";
import { useDateText } from "../guests/format";
import { useRead, useSend } from "../guests/request";
import { practiceMessages } from "./messages";

const FROM = 11 * 60;
const TO = 22 * 60;
const DEFAULT_MINUTE = 19 * 60;
/** 選ばなかったこと。空の文字は選択肢に使えない */
const NONE = "none";

/** «サイトから予約が来た» を画面から起こす。電文は本物と同じ入口を通るので、台帳・受付箱・在庫まで同じに動く */
export function PracticeSitePanel() {
	const t = useT(practiceMessages);
	const { can } = useStore();
	const canAct = can("reservation:write");
	const { send, isBusy } = useSend("channels");
	const query = useRead<PracticeSite>("channels", "/channels/practice-site");
	const site = query.data;
	const [editing, setEditing] = useState<"new" | PracticeSiteBooking | null>(null);
	const [cancelling, setCancelling] = useState<PracticeSiteBooking | null>(null);
	const act = async (input: PracticeSiteInput, message?: string) => {
		const sent = await send("POST", "/channels/practice-site", input);
		if (sent.ok && message) showToast({ message });
		return sent.ok;
	};
	return (
		<Section
			title={t("title")}
			description={t("lead")}
			aside={canAct && site && <Button onClick={() => setEditing("new")}>{t("book")}</Button>}>
			{!site ? (
				query.isError ? (
					<ErrorState error={query.error} onRetry={() => void query.refetch()} />
				) : (
					<SkeletonRows count={3} />
				)
			) : (
				<div className="flex flex-col gap-6">
					<Bookings bookings={site.bookings} canAct={canAct} onChange={setEditing} onCancel={setCancelling} />
					<Inventory inventory={site.inventory} />
					{canAct && (
						<Switch
							label={t("down")}
							description={t("downHint")}
							checked={site.isDown}
							onChange={(isDown) => void act({ type: "outage", isDown })}
						/>
					)}
				</div>
			)}
			{editing && site && (
				<BookingSheet
					site={site}
					booking={editing === "new" ? null : editing}
					isBusy={isBusy}
					onClose={() => setEditing(null)}
					onSubmit={async (input) => {
						const isLost = input.type !== "outage" && input.isLost;
						if (await act(input, t(isLost ? "lostDone" : input.type === "book" ? "booked" : "changed")))
							setEditing(null);
					}}
				/>
			)}
			<ConfirmDialog
				isOpen={cancelling !== null}
				onClose={() => setCancelling(null)}
				onConfirm={() =>
					void act({ type: "cancel", externalId: cancelling!.externalId, isLost: false }, t("cancelled")).then(() =>
						setCancelling(null),
					)
				}
				isBusy={isBusy}
				title={t("cancelTitle")}
				body={t("cancelBody")}
				confirmLabel={t("cancelSubmit")}
			/>
		</Section>
	);
}

function Bookings({
	bookings,
	canAct,
	onChange,
	onCancel,
}: {
	bookings: PracticeSite["bookings"];
	canAct: boolean;
	onChange: (booking: PracticeSiteBooking) => void;
	onCancel: (booking: PracticeSiteBooking) => void;
}) {
	const t = useT(practiceMessages);
	const { store } = useStore();
	const { ofMs } = useDateText();
	const dateOf = (ms: number) => toServiceTime(new Date(ms), store.timeZone, store.dayEndHour).serviceDate;
	return (
		<div className="flex flex-col gap-2">
			<h3 className="text-body font-bold">{t("bookings")}</h3>
			{bookings.length === 0 ? (
				<p className="text-body text-ink-3">{t("empty")}</p>
			) : (
				<ul className="divide-y divide-line border-y border-line">
					{bookings.map((booking) => {
						const isOff = booking.status === "cancelled" || booking.storeStatus === "cancelled";
						return (
							<li
								key={booking.externalId}
								className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-2.5">
								<div className="flex min-w-0 flex-col">
									<p className="flex flex-wrap items-center gap-x-3 text-body font-semibold">
										<span>
											{ofMs(booking.startMs, true)} {formatTime(booking.startMs, store.timeZone, store.dayEndHour)}
										</span>
										<span>{t("partyOf", { n: booking.partySize })}</span>
										<span className="min-w-0 [overflow-wrap:anywhere]">{booking.guest.name}</span>
										{isOff && <Badge>{t(booking.status === "cancelled" ? "isCancelled" : "byStore")}</Badge>}
									</p>
									{booking.reservationId === null ? (
										<p className="text-note text-ink-3">{t("notInLedger")}</p>
									) : (
										<Link
											to={`/app/${store.id}/reservations/${booking.reservationId}?date=${dateOf(booking.startMs)}`}
											className="inline-flex min-h-tap items-center self-start text-note font-semibold underline underline-offset-4">
											{t("inLedger")}
										</Link>
									)}
								</div>
								{canAct && !isOff && (
									<div className="flex gap-2">
										<Button onClick={() => onChange(booking)}>{t("change")}</Button>
										<Button variant="quiet" onClick={() => onCancel(booking)}>
											{t("cancel")}
										</Button>
									</div>
								)}
							</li>
						);
					})}
				</ul>
			)}
		</div>
	);
}

const SHOWN_DAYS = 7;

/** サイトの側に見えている空き。止めたとき・切れたときに、ここが «満席» や古いままになるのを見る */
function Inventory({ inventory }: { inventory: PracticeSite["inventory"] }) {
	const t = useT(practiceMessages);
	const { store } = useStore();
	const { text } = useDateText();
	const time = (ms: number) => formatTime(ms, store.timeZone, store.dayEndHour);
	const wordOf = (day: PracticeSite["inventory"][number]) => {
		if (day.isClosed) return t("closed");
		const open = day.seatTypes.flatMap((seat) =>
			seat.slots.filter((slot) => slot.remaining > 0).map((slot) => slot.startMs),
		);
		return open.length === 0
			? t("full")
			: t("openSlots", { from: time(Math.min(...open)), to: time(Math.max(...open)) });
	};
	return (
		<div className="flex flex-col gap-2">
			<h3 className="text-body font-bold">{t("inventory")}</h3>
			{inventory.length === 0 ? (
				<p className="text-body text-ink-3">{t("inventoryEmpty")}</p>
			) : (
				<ul className="divide-y divide-line border-y border-line">
					{inventory.slice(0, SHOWN_DAYS).map((day) => (
						<li key={day.serviceDate} className="flex flex-wrap items-baseline gap-x-4 py-2.5 text-body">
							<span className="w-28 font-semibold">{text(day.serviceDate, true)}</span>
							<span className="flex-1">{wordOf(day)}</span>
							<span className="text-note text-ink-3">{t("inventoryAt", { time: time(day.receivedMs) })}</span>
						</li>
					))}
				</ul>
			)}
		</div>
	);
}

function BookingSheet({
	site,
	booking,
	isBusy,
	onClose,
	onSubmit,
}: {
	site: PracticeSite;
	booking: PracticeSiteBooking | null;
	isBusy: boolean;
	onClose: () => void;
	onSubmit: (input: PracticeSiteInput) => void;
}) {
	const t = useT(practiceMessages);
	const { store } = useStore();
	const today = useToday();
	const start = booking && toServiceTime(new Date(booking.startMs), store.timeZone, store.dayEndHour);
	const isTodayOver = toInstant(today, DEFAULT_MINUTE, store.timeZone).getTime() < Date.now();
	const [date, setDate] = useState(start?.serviceDate ?? (isTodayOver ? addDays(today, 1) : today));
	const [minute, setMinute] = useState(start?.minute ?? DEFAULT_MINUTE);
	const [partySize, setPartySize] = useState(booking?.partySize ?? 2);
	const [name, setName] = useState<string>(t("sampleName"));
	const [course, setCourse] = useState(NONE);
	const [request, setRequest] = useState("");
	const [isTricky, setIsTricky] = useState(false);
	const [isLost, setIsLost] = useState(false);
	const [isTried, setIsTried] = useState(false);
	const submit = () => {
		setIsTried(true);
		const startMs = toInstant(date, minute, store.timeZone).getTime();
		if (booking) {
			onSubmit({ type: "change", externalId: booking.externalId, startMs, partySize, isOutOfOrder: isTricky, isLost });
			return;
		}
		if (name.trim() === "") return;
		onSubmit({
			type: "book",
			startMs,
			partySize,
			guestName: name.trim(),
			phoneE164: null,
			media: null,
			seatTypeCode: null,
			courseCode: course === NONE ? null : course,
			request: request.trim() || null,
			isSentTwice: isTricky,
			isLost,
		});
	};
	return (
		<Sheet
			isOpen
			onClose={onClose}
			title={t(booking ? "changeTitle" : "bookTitle")}
			footer={
				<Button variant="primary" isFullWidth isBusy={isBusy} onClick={submit}>
					{t(booking ? "changeSubmit" : "submit")}
				</Button>
			}>
			<FormStack>
				<Field label={t("date")}>
					<DateField value={date} today={today} onChange={setDate} isDisabled={(day) => day < today} />
				</Field>
				<Field label={t("time")}>
					<TimeField value={minute} onChange={setMinute} from={FROM} to={TO} />
				</Field>
				<Field label={t("party")}>
					<Stepper value={partySize} min={1} max={100} unit={t("people")} onChange={setPartySize} />
				</Field>
				{!booking && (
					<>
						<Field label={t("name")} error={isTried && name.trim() === "" ? t("nameNeeded") : null}>
							<Input value={name} maxLength={100} onChange={(event) => setName(event.target.value)} />
						</Field>
						{site.courses.length > 0 && (
							<Field label={t("course")}>
								<Select
									value={course}
									onChange={setCourse}
									options={[
										{ value: NONE, label: t("noCourse") },
										...site.courses.map(({ code, name: label }) => ({ value: code, label })),
									]}
								/>
							</Field>
						)}
						<Field label={t("request")}>
							<Textarea value={request} maxLength={500} onChange={(event) => setRequest(event.target.value)} />
						</Field>
					</>
				)}
				<Checkbox
					label={t(booking ? "outOfOrder" : "twice")}
					description={t(booking ? "outOfOrderHint" : "twiceHint")}
					checked={isTricky}
					onChange={setIsTricky}
				/>
				<Checkbox label={t("lost")} description={t("lostHint")} checked={isLost} onChange={setIsLost} />
			</FormStack>
		</Sheet>
	);
}
