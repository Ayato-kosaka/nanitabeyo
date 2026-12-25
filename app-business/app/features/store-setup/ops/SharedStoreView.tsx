import type { SharedReservation, SharedStoreView } from "@shared/contracts/ops";
import { formatMinute } from "@shared/domain/serviceDate";
import { useT } from "../../../lib/i18n";
import { formatPhone } from "../../../lib/phone";
import { formatTime, weekdayNames } from "../../../lib/time";
import { Badge, DateField, EmptyState, Facts, Field, List, Notice, Section } from "../../../ui";
import { sourceMessages } from "../../ledger/messages";
import { statusMessages } from "../../ledger/statusStyle";
import { useWhen } from "../../org/when";
import { isEmptyWeek, weekSummary } from "../hours/HoursForm";
import { beforeText } from "../reception/before";
import { receptionMessages } from "../reception/messages";
import { sharedMessages } from "./reviewMessages";

/** 店舗が共有している設定と予約の状況。閲覧のみで、操作のボタンは置かない */
export function SharedStoreView({
	store,
	onDateChange,
}: {
	store: SharedStoreView;
	onDateChange: (date: string) => void;
}) {
	const t = useT(sharedMessages);
	const when = useWhen(store.timeZone);
	const date = (ms: number) => when.dateTime(new Date(ms).toISOString());
	const people = store.reservations.reduce((sum, item) => sum + item.partySize, 0);
	return (
		<div className="grid gap-x-4 gap-y-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]">
			<div className="flex min-w-0 flex-col gap-5">
				<Section>
					<Notice title={t("left", { n: Math.max(0, Math.ceil((store.expiresMs - Date.now()) / 60_000)) })}>
						<p>{t("readOnly")}</p>
						<p>{t(store.includesGuests ? "withGuests" : "guestHidden")}</p>
					</Notice>
					<Facts
						items={[
							{ label: t("company"), value: store.organizationName },
							{
								label: t("status"),
								value: `${t(store.status)}・${t(store.isVerified ? "verified" : "unverified")}`,
							},
							{ label: t("seats"), value: t("seatsValue", store.seats) },
							{ label: t("failures"), value: t("failuresValue", { n: store.failedMessages }) },
							{
								label: t("devices"),
								value:
									store.devices.length === 0 ? (
										t("noDevices")
									) : (
										<ul className="flex flex-col gap-1">
											{store.devices.map((device, index) => (
												<li key={index}>
													{`${device.name}・${device.lastSeenMs === null ? t("neverSeen") : t("lastSeen", { date: date(device.lastSeenMs) })}`}
												</li>
											))}
										</ul>
									),
							},
						]}
					/>
				</Section>
				<Section title={t("hours")}>
					{isEmptyWeek(store.hours.week) ? (
						<p className="text-body">{t("noHours")}</p>
					) : (
						<Facts
							items={weekSummary(store.hours.week).map(({ days, slots }) => ({
								label: days,
								value: slots.length > 0 ? slots.join("、") : t("closedDay"),
							}))}
						/>
					)}
				</Section>
				<Reception store={store} dateText={date} />
			</div>
			<Section
				title={t("reservations")}
				description={t("count", { n: store.reservations.length, people })}
				aside={
					<Field label={t("date")}>
						<DateField value={store.date} today={store.today} onChange={onDateChange} />
					</Field>
				}>
				{store.reservations.length === 0 ? (
					<EmptyState title={t("noReservations")} />
				) : (
					<List>
						{store.reservations.map((item) => (
							<Reservation key={item.id} item={item} timeZone={store.timeZone} />
						))}
					</List>
				)}
			</Section>
		</div>
	);
}

function Reception({ store, dateText }: { store: SharedStoreView; dateText: (ms: number) => string }) {
	const t = useT(sharedMessages);
	const before = useT(receptionMessages);
	const { reception, periods } = store;
	const pausedMs = reception.webPausedUntilMs;
	const isPaused = pausedMs !== null && pausedMs > Date.now();
	const web = !reception.webEnabled
		? t("webOff")
		: isPaused
			? t("webPaused", { time: dateText(pausedMs) })
			: t("webOn");
	return (
		<Section title={t("reception")}>
			<Facts
				items={[
					{ label: t("status"), value: web },
					{ label: t("confirm"), value: t(reception.webConfirmMode === "request" ? "request" : "instant") },
					{ label: t("party"), value: t("partyValue", { min: reception.webMinParty, max: reception.webMaxParty }) },
					{ label: t("lead_time"), value: beforeText(reception.webLeadMinutes, before) },
					{ label: t("ahead"), value: t("aheadValue", { n: reception.webMaxDaysAhead }) },
					{ label: t("duration"), value: t("minutes", { n: reception.defaultDurationMinutes }) },
					{
						label: t("periods"),
						value: (
							<ul className="flex flex-col gap-1">
								{periods.map((period) => (
									<li key={period.id}>
										{`${period.name}・${period.daysOfWeek.map((day) => weekdayNames()[day]).join("")} ${formatMinute(period.startMinute)}〜${formatMinute(period.lastEntryMinute)}${period.isWebOpen ? "" : `（${t("webOff")}）`}`}
									</li>
								))}
							</ul>
						),
					},
				]}
			/>
		</Section>
	);
}

function Reservation({ item, timeZone }: { item: SharedReservation; timeZone: string }) {
	const t = useT(sharedMessages);
	const status = useT(statusMessages);
	const source = useT(sourceMessages);
	const { guest } = item;
	return (
		<li className="flex flex-col gap-1 py-3">
			<div className="flex flex-wrap items-center gap-x-3 gap-y-1">
				<span className="text-body font-bold tabular-nums">
					{`${formatTime(item.startMs, timeZone)}〜${formatTime(item.endMs, timeZone)}`}
				</span>
				<span className="text-body font-semibold">{t("partyValue", { min: item.partySize, max: item.partySize })}</span>
				<Badge>{item.status in statusMessages.ja ? status(item.status as "confirmed") : item.status}</Badge>
			</div>
			<p className="text-note text-ink-3">
				{[
					item.isUnassigned || item.tableNames.length === 0 ? t("unassigned") : item.tableNames.join("・"),
					item.source in sourceMessages.ja ? source(item.source as "phone") : item.source,
				].join("・")}
			</p>
			{guest && (
				<div className="flex flex-col gap-0.5 text-body [overflow-wrap:anywhere]">
					{(guest.name || guest.phoneE164) && (
						<p>{[guest.name, guest.phoneE164 && formatPhone(guest.phoneE164)].filter(Boolean).join("・")}</p>
					)}
					{guest.request && <p className="whitespace-pre-line">{`${t("request_note")}: ${guest.request}`}</p>}
					{guest.staffNote && <p className="whitespace-pre-line">{`${t("staffNote")}: ${guest.staffNote}`}</p>}
				</div>
			)}
		</li>
	);
}
