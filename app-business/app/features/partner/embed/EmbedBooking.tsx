import type { EmbedContext } from "@shared/contracts/posConnection";
import { minuteOf } from "@shared/domain/ledger/select";
import { toServiceTime } from "@shared/domain/serviceDate";
import { useEffect, useRef, useState } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router";
import { useExternalStore } from "../../../lib/externalStore";
import { useLocale, useT } from "../../../lib/i18n";
import { formatPhone } from "../../../lib/phone";
import { useStore } from "../../../lib/store";
import { formatDate, formatMinute, joinDateTime } from "../../../lib/time";
import { permissionMessages } from "../../../nav/messages";
import { useIsSending, useLedger, useLedgerDay, useSyncStatus } from "../../../offline";
import { BottomBar, Button, Facts, LinkButton, NoPermission, Page } from "../../../ui";
import {
	BookingFields,
	BookingSummary,
	DeclineRow,
	ledgerMessages,
	tableNames,
	useLedgerDate,
	useNewBooking,
} from "../../ledger";
import { BookingNotice } from "../../messaging/BookingNotice";
import { CloseButton, useOpenSession } from "./EmbedFrame";
import { onHostMessage } from "./host";
import { embedMessages } from "./messages";

/** POS の画面の中で予約を登録する。POS で押した卓・人数・電話番号が入った状態から始まる */
export function EmbedBooking() {
	const { session } = useOpenSession();
	const permission = useT(permissionMessages);
	// オフラインで権限が減っている間も、開いた画面と入力した内容は残す
	if (!session.store.permissions.includes("reservation:write")) {
		return <NoPermission permissionLabel={permission("reservation:write")} />;
	}
	return <BookingForm />;
}

function BookingForm() {
	const t = useT(ledgerMessages);
	const own = useT(embedMessages);
	const navigate = useNavigate();
	const { session } = useOpenSession();
	const { store } = useStore();
	const { connection } = useSyncStatus();
	const [params] = useSearchParams();
	const location = useLocation();
	const { date } = useLedgerDate();
	const [preset] = useState(() => {
		// POS から渡された値は、最初に開いたこの画面だけで使う。台帳から開いた登録には持ち越さない
		const given: EmbedContext = (location.state as { isFirst?: boolean } | null)?.isFirst ? session.context : {};
		const at = params.get("at");
		const start =
			given.startMs === undefined ? null : toServiceTime(new Date(given.startMs), store.timeZone, store.dayEndHour);
		return {
			given,
			date: start?.serviceDate ?? date,
			tableId: params.get("table") ?? given.tableIds?.[0] ?? null,
			minute: start?.minute ?? (at && /^\d+$/.test(at) ? Number(at) : null),
		};
	});
	const [saved, setSaved] = useState<{ id: string; date: string } | null>(null);
	const booking = useNewBooking(preset, { onSaved: (id, day) => setSaved({ id, date: day }) });
	const { change } = booking;
	useEffect(() => {
		const fill = ({ phone, partySize }: Pick<EmbedContext, "phone" | "partySize">) =>
			change({ ...(phone ? { phone: formatPhone(phone) } : {}), ...(partySize ? { partySize } : {}) });
		fill(preset.given);
		return onHostMessage(session.parentOrigin, (message) => {
			if (message.type === "context") fill(message);
		});
	}, [change, preset, session.parentOrigin]);

	const isSending = useIsSending(saved?.id ?? "");
	const ledger = useLedger();
	const rejected = useExternalStore(ledger.rejected);
	const wasRejected = useRef(false);
	useEffect(() => {
		// サーバーが断ったら、入力した内容のまま入力の画面に戻る
		if (saved && rejected.length > 0 && !wasRejected.current) setSaved(null);
		wasRejected.current = rejected.length > 0;
	}, [saved, rejected]);
	const save = () => {
		if (connection === "online") void booking.save();
	};
	if (saved && !isSending) return <Saved {...saved} />;
	const open = (id: string) => void navigate(`/embed/reservations/${id}?date=${booking.date}`);
	return (
		<Page title={t("newTitle")} backTo={{ to: `/embed/ledger?date=${booking.date}`, label: t("backToLedger") }}>
			<form
				noValidate
				className="pb-[calc(var(--action-bar-h,72px)+24px)]"
				onSubmit={(event) => {
					event.preventDefault();
					save();
				}}>
				<BookingFields booking={booking} onOpenReservation={open} isWide />
				{booking.view && !booking.needsTables && (
					<BottomBar hasNav={false} className="flex-wrap gap-x-4! gap-y-1!">
						<DeclineRow booking={booking} />
						<div className="min-w-0 flex-1 max-sm:basis-full">
							<BookingSummary booking={booking} />
							<BookingNotice booking={booking} />
						</div>
						<Button
							type="submit"
							size="l"
							variant="primary"
							className="max-sm:w-full"
							isBusy={booking.isBusy || saved !== null}
							disabledReason={connection === "online" ? booking.blockedReason : own("needsConnection")}>
							{booking.saveLabel}
						</Button>
					</BottomBar>
				)}
			</form>
		</Page>
	);
}

function Saved({ id, date }: { id: string; date: string }) {
	const own = useT(embedMessages);
	const t = useT(ledgerMessages);
	const locale = useLocale();
	const { session } = useOpenSession();
	const { state } = useLedgerDay(date);
	const row = state?.reservations[id];
	const tables = state
		? tableNames(
				state,
				(state.seats[id] ?? []).map((seat) => seat.tableId),
			)
		: "";
	return (
		<Page title={own("savedTitle")} width="form">
			<div className="flex flex-col gap-6" data-testid="embed-saved">
				{state && row && (
					<Facts
						items={[
							{
								label: own("when"),
								value: joinDateTime(formatDate(date, locale), formatMinute(minuteOf(state, row.startMs))),
							},
							{ label: own("party"), value: t("party", { n: row.partySize }) },
							{ label: own("tables"), value: tables || t("unassigned") },
							{ label: own("name"), value: row.guestName ?? "" },
						]}
					/>
				)}
				<div className="flex flex-wrap gap-2">
					<CloseButton session={session} />
					<LinkButton size="l" to={`/embed/reservations/${id}?date=${date}`}>
						{own("openReservation")}
					</LinkButton>
					<LinkButton size="l" variant="quiet" to={`/embed/ledger?date=${date}`}>
						{own("openLedger")}
					</LinkButton>
				</div>
			</div>
		</Page>
	);
}
