import type { LedgerState, Reservation } from "@shared/domain/ledger/types";
import { readMerged } from "@shared/domain/ledger/merged";
import { isFromMedia } from "@shared/domain/ledger/select";
import { isOccupying } from "@shared/domain/reservationStatus";
import { useQuery } from "@tanstack/react-query";
import { Lock } from "lucide-react";
import { useState } from "react";
import { useLocale, useT } from "../../../lib/i18n";
import { useStore } from "../../../lib/store";
import { formatDate, formatTime } from "../../../lib/time";
import { useLedger, useLedgerReads, useToday } from "../../../offline";
import {
	Badge,
	Button,
	DateField,
	ErrorState,
	Facts,
	Field,
	LinkButton,
	Notice,
	Page,
	SaveBar,
	Section,
	SkeletonRows,
} from "../../../ui";
import { ReservationCoupon } from "../../coupons/ReservationCoupon";
import { EditNotice } from "../../messaging/BookingNotice";
import { ReservationMessages } from "../../messaging/ReservationMessages";
import { ReservationPaymentSection } from "../../payments/ReservationPayment";
import { GuestFields, useGuestFacts } from "../booking/GuestFields";
import { bookingMessages } from "../booking/messages";
import { DetailFields } from "../booking/MoreFields";
import { PartyPicker } from "../booking/PartyPicker";
import { SeatResult } from "../booking/SeatResult";
import { TimeGrid } from "../booking/TimeGrid";
import { WordPicker } from "../booking/WordPicker";
import { COMMON_ALLERGENS, ledgerMessages, sourceMessages } from "../messages";
import { StatusTag } from "../ReservationList";
import { ReservationActions } from "../ReservationPanel";
import { visualStatusOf } from "../statusStyle";
import { TablePicker } from "../TablePicker";
import { tableNames } from "../tableSet";
import { useGuestLabel } from "../useGuestLabel";
import { useLedgerActions } from "../useLedgerActions";
import { useIsPhone } from "../../../lib/useMediaQuery";
import { useStatusText } from "../useStatusText";
import { HistoryList } from "./HistoryList";
import { detailMessages, lockMessages } from "./messages";
import { useReservationEdit, type ReservationEdit } from "./useReservationEdit";

/** 予約 1 件の画面。上に状態と次の一手、左に内容、右に席・お客様・変更の記録 */
export function ReservationDetail({
	state,
	row,
	nowMs,
	onMoved,
}: {
	state: LedgerState;
	row: Reservation;
	nowMs: number;
	/** 別の日へ移した */
	onMoved: (date: string) => void;
}) {
	const t = useT(detailMessages);
	const shared = useT(ledgerMessages);
	const source = useT(sourceMessages);
	const locale = useLocale();
	const { store, can } = useStore();
	const statusText = useStatusText();
	const name = useGuestLabel()(row);
	const edit = useReservationEdit(state, row, onMoved);
	const canWrite = can("reservation:write") && row.status !== "deleted";
	const { status } = visualStatusOf(row, nowMs, state.settings);
	const time = (ms: number) => formatTime(ms, state.timeZone, state.settings.dayEndHour);
	// スマホでは題の横に置くと、名前が 1 文字ずつ折れる
	const isPhone = useIsPhone();
	const actions = canWrite && (
		<div className="flex flex-wrap items-start gap-2">
			<ReservationActions state={state} reservation={row} nowMs={nowMs} hasEditLink={false} />
		</div>
	);
	return (
		<Page
			title={name}
			lead={
				<span className="flex flex-wrap items-center gap-x-3 gap-y-1">
					<StatusTag status={status} text={statusText(row, nowMs, state.settings)} />
					<span className="font-semibold text-ink">
						{formatDate(row.serviceDate, locale)} {time(row.startMs)} {shared("party", { n: row.partySize })}
					</span>
					<span>
						{source(row.source)}・{row.code}
					</span>
				</span>
			}
			backTo={{ to: `/app/${store.id}/ledger?date=${row.serviceDate}&r=${row.id}`, label: t("back") }}
			actions={!isPhone && actions}
			toolbar={isPhone && actions && <div className="pb-3">{actions}</div>}>
			<div className="grid grid-cols-1 gap-x-4 gap-y-5 lg:grid-cols-[minmax(0,1fr)_minmax(320px,400px)]">
				<div className="flex min-w-0 flex-col gap-5">
					{row.allergies.length > 0 && (
						<p className="mb-6 rounded-m border-[1.5px] border-allergy bg-allergy-bg px-3 py-2 text-allergy">
							<span className="text-sub font-semibold">{shared("allergy")}</span>
							<span className="block text-section font-bold">{row.allergies.join("・")}</span>
						</p>
					)}
					<CancelNote row={row} />
					<ScheduleSection state={state} row={row} edit={edit} canWrite={canWrite} nowMs={nowMs} />
					<ContentSection state={state} row={row} edit={edit} canWrite={canWrite} />
				</div>
				<div className="flex min-w-0 flex-col gap-5">
					<SeatSection state={state} row={row} />
					<GuestSection state={state} row={row} />
					<ReservationMessages row={row} nowMs={nowMs} isAddingEmail={edit.isAddingEmail} />
					{row.paymentStatus !== "none" && <ReservationPaymentSection reservationId={row.id} />}
					<ReservationCoupon row={row} />
					<HistoryList state={state} reservationId={row.id} lockNo={row.lockNo} />
				</div>
			</div>
			{canWrite && (
				<SaveBar
					isDirty={edit.isDirty}
					isSaving={edit.isBusy}
					errorCount={Object.values(edit.errors).filter(Boolean).length}
					note={<EditNotice row={row} edit={edit} nowMs={nowMs} />}
					onSave={() => void edit.save()}
					onDiscard={edit.discard}
					saveLabel={t("save")}
				/>
			)}
		</Page>
	);
}

/** システムが取り消したときに、理由の欄へ記録されるコード。店舗の担当者には文で表示する */
const CANCEL_CODES = ["hold_expired", "released", "offer_closed"] as const;

function CancelNote({ row }: { row: Reservation }) {
	const t = useT(detailMessages);
	if (row.status !== "cancelled") {
		return row.overrideReason ? (
			<div className="pb-6">
				<Notice tone="warn">{t("overrideReason", { reason: row.overrideReason })}</Notice>
			</div>
		) : null;
	}
	const by = {
		guest: "cancelledByGuest",
		store: "cancelledByStore",
		media: "cancelledByMedia",
		system: "cancelledBySystem",
	} as const;
	const code = CANCEL_CODES.find((known) => known === row.cancelReason);
	const merged = readMerged(row.cancelReason);
	return (
		<div className="pb-6">
			<Notice title={row.cancelledBy ? t(by[row.cancelledBy]) : t("cancelReason")}>
				{merged
					? t(merged.code ? "cancelMergedInto" : "cancelMerged", { code: merged.code ?? "" })
					: code
						? t(`cancelCode_${code}`)
						: row.cancelReason}
			</Notice>
		</div>
	);
}

function ScheduleSection({
	state,
	row,
	edit,
	canWrite,
	nowMs,
}: {
	state: LedgerState;
	row: Reservation;
	edit: ReservationEdit;
	canWrite: boolean;
	nowMs: number;
}) {
	const t = useT(detailMessages);
	const shared = useT(ledgerMessages);
	const booking = useT(bookingMessages);
	const today = useToday();
	const locale = useLocale();
	const ledger = useLedger();
	const { target, draft, change, placement, schedule, isOpen, setIsOpen } = edit;
	const time = (ms: number) => formatTime(ms, state.timeZone, state.settings.dayEndHour);
	const isSeated = row.status === "seated" || row.status === "paid";
	const canEdit = canWrite && isOccupying(row.status);
	return (
		<Section
			title={t("when")}
			aside={
				canEdit && (
					<Button aria-expanded={isOpen} onClick={() => setIsOpen(!isOpen)}>
						{t(isOpen ? "closeEdit" : "change")}
					</Button>
				)
			}>
			<Facts
				items={[
					{
						label: shared("time"),
						value: (
							<span className="text-section font-bold">
								{formatDate(row.serviceDate, locale)}{" "}
								<span className="whitespace-nowrap">
									{time(row.startMs)}〜{time(row.endMs)}
								</span>
								<span className="ml-2 text-note font-normal text-ink-3">
									{shared("minutesLong", { n: Math.round((row.endMs - row.startMs) / 60_000) })}
								</span>
							</span>
						),
					},
					{
						label: shared("partyLabel"),
						value: (
							<span className="text-section font-bold">
								{shared("party", { n: row.partySize })}
								{row.childCount > 0 && (
									<span className="ml-2 text-note font-normal text-ink-3">
										{shared("children", { n: row.childCount })}
									</span>
								)}
							</span>
						),
					},
				]}
			/>
			{isOpen && canEdit && (
				<div className="flex flex-col gap-5 rounded-m border border-line-strong bg-surface p-4">
					{isFromMedia(row) && <Notice tone="warn">{t("mediaOwned")}</Notice>}
					{!isSeated && (
						<div className="-ml-2.5">
							<DateField value={edit.date} today={today} onChange={edit.setDate} />
						</div>
					)}
					<Field label={booking("partySize")}>
						<PartyPicker value={draft.partySize} onChange={(partySize) => change({ partySize })} />
					</Field>
					{!target.state || !placement ? (
						target.error ? (
							<ErrorState error={target.error} onRetry={() => void ledger.load(edit.date)} />
						) : (
							<SkeletonRows count={3} />
						)
					) : (
						<>
							{!isSeated && (
								<Field label={booking("times")}>
									<TimeGrid
										state={target.state}
										slots={placement.slots}
										value={draft.minute}
										onChange={(minute) => change({ minute })}
										fromMs={edit.date === today ? nowMs - state.settings.slotMinutes * 60_000 : 0}
									/>
								</Field>
							)}
							{schedule && (
								<SeatResult
									state={target.state}
									draft={draft}
									placement={schedule.placement}
									preview={schedule.preview}
									reservationId={row.id}
									offline={null}
									onChange={change}
									isTableHidden
								/>
							)}
							{edit.isStuck && (
								<Notice
									action={
										<Button isBusy={edit.isBusy} onClick={() => void edit.freeAndSave()}>
											{t("freeAndMove")}
										</Button>
									}>
									{t("lockedConflict")}
								</Notice>
							)}
						</>
					)}
				</div>
			)}
		</Section>
	);
}

function ContentSection({
	state,
	row,
	edit,
	canWrite,
}: {
	state: LedgerState;
	row: Reservation;
	edit: ReservationEdit;
	canWrite: boolean;
}) {
	const t = useT(detailMessages);
	const shared = useT(ledgerMessages);
	const booking = useT(bookingMessages);
	const { can } = useStore();
	const canSeeNotes = can("guest:read_sensitive");
	const { draft, change } = edit;
	if (!canWrite) {
		const courses = (state.courseLines[row.id] ?? []).map((line) => `${line.name} × ${line.quantity}`).join("、");
		const items = [
			{ label: shared("course"), value: courses },
			{ label: shared("request"), value: row.guestRequest },
			{ label: shared("occasion"), value: row.occasion },
			{ label: shared("staffNote"), value: row.staffNote },
			{ label: shared("tags"), value: row.tags.join("・") },
		].filter((item) => item.value);
		return (
			<Section title={t("notes")}>
				{items.length > 0 ? <Facts items={items} /> : <p className="text-ink-3">{t("none")}</p>}
			</Section>
		);
	}
	return (
		<Section title={t("notes")}>
			<div className="flex flex-col gap-5">
				{can("guest:read_contact") && (
					<GuestFields
						state={state}
						draft={draft}
						guest={null}
						onChange={change}
						onPick={(guest) =>
							guest &&
							change({
								guestId: guest.id,
								name: guest.name,
								...(draft.email.trim() === "" && guest.email && { email: guest.email }),
								...(canSeeNotes && { allergies: [...new Set([...draft.allergies, ...guest.allergies])] }),
							})
						}
						errors={edit.errors}
						isPassive
					/>
				)}
				{canSeeNotes && (
					<Field label={booking("allergy")} hint={booking("allergyNone")}>
						<WordPicker
							label={booking("allergy")}
							common={COMMON_ALLERGENS}
							value={draft.allergies}
							onChange={(allergies) => change({ allergies })}
							otherLabel={booking("otherAllergy")}
						/>
					</Field>
				)}
				<DetailFields state={state} draft={draft} onChange={change} isNotesHidden={!canSeeNotes} />
			</div>
		</Section>
	);
}

function SeatSection({ state, row }: { state: LedgerState; row: Reservation }) {
	const t = useT(detailMessages);
	const shared = useT(ledgerMessages);
	const lock = useT(lockMessages);
	const { can } = useStore();
	const { run } = useLedgerActions(state.serviceDate);
	const name = useGuestLabel()(row);
	const [isPicking, setIsPicking] = useState(false);
	const tableIds = (state.seats[row.id] ?? []).map((seat) => seat.tableId);
	const isLocked = row.lockKind !== "none";
	const canMove = can("seating:write") && isOccupying(row.status);
	return (
		<Section
			title={t("seat")}
			aside={canMove && <Button onClick={() => setIsPicking(true)}>{shared("changeTable")}</Button>}>
			<p className="flex items-center gap-2 text-title font-bold">
				{isLocked && <Lock aria-label={shared("locked")} className="size-5 shrink-0" />}
				{tableIds.length > 0 ? tableNames(state, tableIds) : shared("notDecided")}
			</p>
			{canMove && tableIds.length > 0 && (
				<div className="flex items-center gap-3">
					<p className="min-w-0 flex-1 text-note text-ink-2">
						{isLocked ? t("lockBody", { reason: row.lockReason ? lock(row.lockReason) : "" }) : t("unlockedBody")}
					</p>
					<Button
						onClick={() =>
							void run({
								type: "seating.lock",
								reservationId: row.id,
								lock: isLocked ? "none" : "table",
								base: { lockNo: row.lockNo },
							})
						}>
						{shared(isLocked ? "unlock" : "lock")}
					</Button>
				</div>
			)}
			<TablePicker
				state={state}
				reservation={row}
				isOpen={isPicking}
				onClose={() => setIsPicking(false)}
				onPick={(command, picked) => {
					setIsPicking(false);
					void run(command, { done: shared("moved", { name, to: tableNames(state, picked) }) });
				}}
			/>
		</Section>
	);
}

function GuestSection({ state, row }: { state: LedgerState; row: Reservation }) {
	const t = useT(detailMessages);
	const booking = useT(bookingMessages);
	const { store, can, isDemo } = useStore();
	const reads = useLedgerReads();
	const facts = useGuestFacts(state);
	const query = useQuery({
		queryKey: ["ledger", store.id, "detail", row.id, row.guestId],
		queryFn: ({ signal }) => reads.detailOf(row.id, signal),
		enabled: can("guest:read"),
		// 名簿が読めなくても、予約の画面は使える
		retry: false,
	});
	const guest = query.data?.guest;
	if (!can("guest:read")) return null;
	return (
		<Section
			title={t("guest")}
			aside={guest && !isDemo && <LinkButton to={`/app/${store.id}/guests/${guest.id}`}>{t("guestPage")}</LinkButton>}>
			{guest ? (
				<div className="flex flex-col gap-1.5">
					<p>{facts(guest)}</p>
					{guest.isBlocked && <p className="font-bold text-danger">{booking("blockedGuest")}</p>}
					{guest.tags.length > 0 && (
						<p className="flex flex-wrap gap-1.5">
							{guest.tags.map((tag) => (
								<Badge key={tag}>{tag}</Badge>
							))}
						</p>
					)}
					{guest.note && <p className="text-note whitespace-pre-line text-ink-2">{guest.note}</p>}
				</div>
			) : (
				<p className="text-ink-3">{query.isPending ? " " : t("noRecord")}</p>
			)}
		</Section>
	);
}
