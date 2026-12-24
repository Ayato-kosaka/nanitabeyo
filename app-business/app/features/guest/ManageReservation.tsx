import type { GuestReservation, GuestSettlement } from "@shared/contracts/guestBooking";
import { ExternalLink, MapPin } from "lucide-react";
import { useState } from "react";
import { useLocation } from "react-router";
import { useT } from "../../lib/i18n";
import { Button, Facts, LinkButton, Notice, showToast } from "../../ui";
import { AttachedCoupon } from "../coupons/GuestCoupons";
import { Block } from "./Block";
import { CalendarMenu } from "./CalendarMenu";
import { wishMessages, wishText } from "./contactMessages";
import { CancelDialog } from "./CancelDialog";
import { ChangeForm } from "./ChangeForm";
import { useGuestFormat, useGuestT } from "./format";
import { CallLink } from "./GuestStates";
import { LateForm } from "./LateForm";
import { manageMessages } from "./manageMessages";
import { VisitForm } from "./VisitForm";

type Text = keyof typeof manageMessages.ja;
const HOUR = 3_600_000;
/** 前日の通知より早く開いた人にも、来店の 2 日前から見せる */
const VISIT_CONFIRM_MS = 48 * HOUR;

function headingOf(booking: GuestReservation, isNew: boolean): { title: Text; body?: Text } {
	switch (booking.status) {
		case "hold":
			return { title: "hold" };
		case "requested":
			return { title: "requested", body: "requestedBody" };
		case "cancelled":
			if (booking.cancelledBy === "guest") return { title: "cancelledByGuest" };
			return { title: booking.cancelledBy === "store" ? "cancelledByStore" : "cancelled" };
		case "no_show":
			return { title: "noShow" };
		case "confirmed":
			return { title: isNew ? "confirmedNew" : "confirmed" };
		default:
			return { title: "visited" };
	}
}

/** 予約の確認。上から «決まったか → いつ・何名 → できること → 取消» の順 */
export function ManageReservation({
	token,
	booking,
	onChanged,
}: {
	token: string;
	booking: GuestReservation;
	/** 変わったので読み直す */
	onChanged: () => void;
}) {
	const t = useT(manageMessages);
	const common = useGuestT();
	const wish = useT(wishMessages);
	const format = useGuestFormat();
	const location = useLocation();
	const isNew = (location.state as { isNew?: boolean } | null)?.isNew === true;
	const [isChanging, setIsChanging] = useState(false);
	const [isCancelling, setIsCancelling] = useState(false);

	const when = format.dateTime(booking.startMs, booking.timeZone);
	const heading = headingOf(booking, isNew);
	const isComing = booking.status === "confirmed" || booking.status === "requested";
	const isBeforeVisit = isComing && Date.now() < booking.startMs + 2 * HOUR;
	const isEnded = !isComing && booking.status !== "hold";
	const canSayLate =
		booking.status === "confirmed" && booking.startMs - Date.now() < 12 * HOUR && Date.now() < booking.startMs + HOUR;

	const leftMs = booking.startMs - Date.now();
	const canConfirmVisit =
		!isNew && booking.status === "confirmed" && !booking.isGuestConfirmed && leftMs > 0 && leftMs <= VISIT_CONFIRM_MS;

	if (isChanging) {
		return (
			<ChangeForm
				token={token}
				booking={booking}
				onClose={() => setIsChanging(false)}
				onChanged={() => {
					setIsChanging(false);
					showToast({ message: t("changed") });
					onChanged();
				}}
			/>
		);
	}
	return (
		<div className="flex flex-col gap-7 pt-6 pb-16">
			<div className="flex flex-col gap-1">
				<p className="font-semibold text-ink-2">{booking.storeName}</p>
				<h1 className="text-title leading-title font-bold">{t(heading.title)}</h1>
				{heading.body && <p className="text-ink-2">{t(heading.body)}</p>}
				{booking.settlement && <Settlement value={booking.settlement} />}
			</div>
			{booking.isPractice && (
				<Notice tone="warn">
					<p>{common("practice")}</p>
				</Notice>
			)}
			{booking.status === "hold" && booking.payment && (
				<div className="flex flex-col gap-3">
					<p>{t("holdBody", { time: format.moment(booking.payment.expiresMs, booking.timeZone) })}</p>
					<LinkButton
						variant="primary"
						size="l"
						isFullWidth
						to={`/pay/${encodeURIComponent(booking.payment.payToken)}?next=/m/${encodeURIComponent(token)}`}>
						{t("holdPay")}
					</LinkButton>
				</div>
			)}

			<Facts
				items={[
					{ label: t("when"), value: <strong className="text-section">{when}</strong> },
					{
						label: t("party"),
						value:
							booking.childCount > 0
								? t("partyChildren", { n: booking.partySize, c: booking.childCount })
								: format.people(booking.partySize),
					},
					...(booking.courses.length > 0
						? [{ label: t("course"), value: booking.courses.map(({ name }) => name).join(common("listSeparator")) }]
						: []),
					...(booking.seatType ? [{ label: t("seat"), value: booking.seatType.name }] : []),
					...(booking.guestName ? [{ label: t("name"), value: booking.guestName }] : []),
					...(booking.allergies.length > 0
						? [
								{
									label: t("allergies"),
									value: booking.allergies.map((item) => wishText(item, wish)).join(common("listSeparator")),
								},
							]
						: []),
					...(booking.occasion ? [{ label: t("occasion"), value: wishText(booking.occasion, wish) }] : []),
					...(booking.request
						? [{ label: t("request"), value: <span className="whitespace-pre-line">{booking.request}</span> }]
						: []),
					{ label: t("code"), value: <span className="tracking-[0.08em]">{booking.code}</span> },
				]}
			/>

			<AttachedCoupon token={token} version={`${booking.status}:${booking.startMs}`} />

			{isBeforeVisit && (
				<div className="flex flex-col gap-3">
					<div className="flex flex-wrap gap-2">
						<CalendarMenu
							fileName={`booking-${booking.code}.ics`}
							entry={{
								uid: `${booking.id}@nanitabeyo`,
								title: t("calendarTitle", { store: booking.storeName, n: booking.partySize }),
								startMs: booking.startMs,
								endMs: booking.endMs,
								location: [booking.storeName, booking.storeAddress].filter(Boolean).join(" "),
								details: `${t("calendarNote", { code: booking.code })}\n${window.location.origin}/m/${token}`,
							}}
						/>
						<MapLink name={booking.storeName} address={booking.storeAddress} label={t("map")} />
					</div>
					{isNew && <KeepLink />}
				</div>
			)}

			{canConfirmVisit && <VisitForm token={token} onSent={onChanged} />}
			{canSayLate && <LateForm token={token} booking={booking} onSent={onChanged} />}

			{isBeforeVisit && (
				<Block title={common("policyTitle")}>
					<p className="text-note text-ink-2">
						{booking.canChange || booking.canCancel
							? t("selfUntil", { deadline: format.moment(booking.changeDeadlineMs, booking.timeZone) })
							: t("deadlinePassed")}
					</p>
					{booking.cancelPolicyText && (
						<p className="text-note whitespace-pre-line text-ink-2">{booking.cancelPolicyText}</p>
					)}
					<div className="flex flex-col gap-2 pt-1">
						{booking.canChange && (
							<Button size="l" isFullWidth onClick={() => setIsChanging(true)}>
								{t("changeTime")}
							</Button>
						)}
						{booking.storePhone && <CallLink phone={booking.storePhone} />}
						{booking.canCancel && (
							<Button
								variant="quiet"
								size="l"
								isFullWidth
								className="text-danger!"
								onClick={() => setIsCancelling(true)}>
								{t("cancel")}
							</Button>
						)}
					</div>
				</Block>
			)}
			{isEnded && booking.storeKey && (
				<LinkButton size="l" isFullWidth to={`/r/${encodeURIComponent(booking.storeKey)}`}>
					{t("again")}
				</LinkButton>
			)}
			{isCancelling && (
				<CancelDialog
					token={token}
					booking={booking}
					onClose={() => setIsCancelling(false)}
					onCancelled={() => {
						setIsCancelling(false);
						onChanged();
					}}
				/>
			)}
		</div>
	);
}

/** 取消のあとに残る «いくら請求され、いくら戻るか»。確認の画面を閉じたあとも、ここで見返せる */
function Settlement({ value }: { value: GuestSettlement }) {
	const t = useT(manageMessages);
	const format = useGuestFormat();
	const money = (amount: number) => format.money(amount, value.currency);
	return (
		<div className="flex flex-col gap-1 pt-1" data-testid="settlement">
			{value.fee === "none" && <p>{t("cancelFree")}</p>}
			{value.fee === "due" && <p>{t("feeDue", { fee: money(value.feeMinor) })}</p>}
			{value.fee === "paid" && <p>{t("feePaid", { fee: money(value.feeMinor) })}</p>}
			{value.refundMinor > 0 && (
				<>
					<p>{t("cancelRefund", { amount: money(value.refundMinor) })}</p>
					<p className="text-note text-ink-2">{t("refundNote")}</p>
				</>
			)}
		</div>
	);
}

/** 地図の会社のページを開く。店の名前と住所だけを渡す */
function MapLink({ name, address, label }: { name: string; address: string | null; label: string }) {
	const query = new URLSearchParams({ api: "1", query: [name, address].filter(Boolean).join(" ") });
	return (
		<a
			href={`https://www.google.com/maps/search/?${query}`}
			target="_blank"
			rel="noreferrer"
			className="inline-flex min-h-[52px] flex-1 items-center justify-center gap-2 rounded-m border border-line-input bg-surface px-5 text-section font-semibold whitespace-nowrap text-ink no-underline hover-fine:bg-surface-2 active:bg-surface-2">
			<MapPin aria-hidden className="size-5" strokeWidth={1.75} />
			{label}
			<ExternalLink aria-hidden className="size-4 text-ink-3" />
		</a>
	);
}

/** 会員登録が無いので、このリンクをなくすと自分では変えられない。だから最初の 1 回は言う */
function KeepLink() {
	const t = useT(manageMessages);
	return (
		<div className="flex flex-col items-start gap-1 text-note text-ink-2">
			<p>{t("keepLink")}</p>
			<button
				type="button"
				className="min-h-tap font-semibold underline underline-offset-4"
				onClick={() => {
					void navigator.clipboard.writeText(window.location.href).then(() => showToast({ message: t("copied") }));
				}}>
				{t("copyLink")}
			</button>
		</div>
	);
}
