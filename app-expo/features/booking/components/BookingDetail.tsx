import type { GuestReservation, GuestSettlement } from "@shared/contracts/guestBooking";
import { ALLERGENS, OCCASIONS } from "@shared/domain/guestBooking";
import {
	CalendarClock,
	CalendarPlus,
	CalendarX,
	Camera,
	CircleCheck,
	Clock,
	MapPin,
	RotateCcw,
	XCircle,
	type LucideIcon,
} from "lucide-react-native";
import type { ReminderReply } from "@shared/domain/guestNotice";
import React, { useEffect, useRef, useState } from "react";
import { Platform, StyleSheet, Text, View } from "react-native";
import { ActionRow } from "@/components/ActionRow";
import type { Palette } from "@/constants/Palette";
import { useSnackbar } from "@/contexts/SnackbarProvider";
import { useAppTheme, useThemedStyles } from "@/contexts/ThemeProvider";
import { BookingFrame } from "@/features/booking/components/BookingFrame";
import { CallStore } from "@/features/booking/components/CallStore";
import { CancelStep } from "@/features/booking/components/CancelStep";
import { ChangeStep } from "@/features/booking/components/ChangeStep";
import { AttachedCoupon } from "@/features/booking/components/Coupons";
import { LateChips } from "@/features/booking/components/LateChips";
import { Block, Facts, Notice, Panel } from "@/features/booking/components/parts";
import { StoreLine } from "@/features/booking/components/StoreLine";
import { SubmitButton } from "@/features/booking/components/SubmitButton";
import { VisitConfirm } from "@/features/booking/components/VisitConfirm";
import type { BookingApi } from "@/features/booking/hooks/useBookingApi";
import { useLoad } from "@/features/booking/hooks/useLoad";
import { addToCalendar } from "@/features/booking/lib/calendar";
import { useBookingFormat } from "@/features/booking/lib/format";
import { openPayment } from "@/features/booking/lib/openPayment";
import { canConfirmVisit, canSayLate, headingOf, isUpcoming, isVisited } from "@/features/booking/lib/status";
import { useAndroidHardwareBack } from "@/hooks/useAndroidHardwareBack";
import { useLogger } from "@/hooks/useLogger";
import { localeTextProps } from "@/features/restaurant/lib/writingDirection";
import i18n from "@/lib/i18n";
import { openExternalUrl } from "@/lib/openExternalUrl";

const WISHES = Object.entries({ ...ALLERGENS, ...OCCASIONS });
/** 台帳に保存した日本語を、表示中の言語に置き換える。自由入力の食材はそのまま */
const wishText = (value: string): string => {
	const known = WISHES.find(([, text]) => text === value);
	return known ? i18n.t(`Booking.wish.${known[0]}`) : value;
};
const mapUrl = ({ storeName, storeAddress }: GuestReservation) =>
	`https://www.google.com/maps/search/?${new URLSearchParams({
		api: "1",
		query: [storeName, storeAddress].filter(Boolean).join(" "),
	})}`;

/** キャンセル後に残る、請求額と返金額 */
function Settlement({ value }: { value: GuestSettlement }) {
	const styles = useThemedStyles(createStyles);
	const format = useBookingFormat();
	const money = (amount: number) => format.money(amount, value.currency);
	const fee = {
		none: () => i18n.t("Booking.cancelFree"),
		due: () => i18n.t("Booking.feeDue", { fee: money(value.feeMinor) }),
		paid: () => i18n.t("Booking.feePaid", { fee: money(value.feeMinor) }),
	}[value.fee]();
	return (
		<View testID="booking-settlement">
			<Text style={styles.text}>{fee}</Text>
			{value.refundMinor > 0 ? (
				<Text style={styles.text}>
					{`${i18n.t("Booking.cancelRefund", { amount: money(value.refundMinor) })}\n${i18n.t("Booking.refundNote")}`}
				</Text>
			) : null}
		</View>
	);
}

/** 状態の見出しに添えるアイコン。確定・手続き中や確認待ち・終了の 3 種類 */
const statusIcon = ({ status }: GuestReservation): LucideIcon =>
	["cancelled", "no_show"].includes(status) ? XCircle : ["hold", "requested"].includes(status) ? Clock : CircleCheck;

/** 予約 1 件。上から、状態 → 店舗・日時・人数 → できること → 変更とキャンセル */
export function BookingDetail({
	api,
	token,
	booking,
	isNew,
	isStale,
	reply,
	onBack,
	onChanged,
	onStore,
	onReview,
}: {
	api: BookingApi;
	token: string;
	booking: GuestReservation;
	/** いま予約したところ */
	isNew: boolean;
	/** 読み直せなかった。見えているのは前に読んだもの */
	isStale: boolean;
	/** 前日の通知で選んだ返事 */
	reply: ReminderReply | null;
	onBack: () => void;
	/** 変わったので読み直す */
	onChanged: () => void;
	onStore: (storeKey: string) => void;
	/** 写真や感想を投稿する */
	onReview: (restaurantId: string) => void;
}) {
	const styles = useThemedStyles(createStyles);
	const { colors } = useAppTheme();
	const format = useBookingFormat();
	const { showSnackbar } = useSnackbar();
	const { logFrontendEvent } = useLogger();
	const attached = useLoad(token, (signal) => api.coupon(token, signal));
	const [mode, setMode] = useState<"view" | "change" | "cancel">(
		reply === "cancel" && booking.canCancel ? "cancel" : "view",
	);
	const back = mode === "view" ? onBack : () => setMode("view");
	useAndroidHardwareBack(back);
	useEffect(() => {
		logFrontendEvent({
			event_name: "booking_detail_view",
			error_level: "log",
			payload: { mode, status: booking.status },
		});
	}, [booking.status, logFrontendEvent, mode]);

	const payUrl = booking.status === "hold" ? booking.payment?.url : undefined;
	const pay = async (url: string) => {
		await openPayment(url);
		onChanged();
	};
	const payRef = useRef(pay);
	payRef.current = pay;
	const [isPayAtOnce] = useState(isNew && Platform.OS !== "web");
	useEffect(() => {
		// 予約の直後は、続けてカードの手続きへ進む。ブラウザ版は操作なしに新しいタブを開けないので、ボタンで進む
		if (isPayAtOnce && payUrl) void payRef.current(payUrl);
	}, [isPayAtOnce, payUrl]);

	if (mode === "change")
		return (
			<ChangeStep
				api={api}
				token={token}
				booking={booking}
				onBack={back}
				onChanged={() => {
					setMode("view");
					showSnackbar(i18n.t("Booking.changed"));
					// 来店日が変わると、クーポンの期間の外になることがある
					attached.reload();
					onChanged();
				}}
			/>
		);
	if (mode === "cancel")
		return (
			<CancelStep
				api={api}
				token={token}
				booking={booking}
				onBack={back}
				onCancelled={() => {
					setMode("view");
					attached.reload();
					onChanged();
				}}
			/>
		);

	const nowMs = Date.now();
	const heading = headingOf(booking, isNew);
	const isComing = isUpcoming(booking, nowMs) && booking.status !== "hold";
	const isEnded = !isComing && booking.status !== "hold";
	const { payment, restaurantId, storeKey, storePhone } = booking;
	const StatusIcon = statusIcon(booking);
	const separator = i18n.t("Booking.listSeparator");
	const fact = (key: string, value: string | null | undefined, isStrong?: boolean) =>
		value ? [{ label: i18n.t(`Booking.${key}`), value, isStrong }] : [];

	return (
		<BookingFrame
			title={i18n.t("Booking.detailTitle")}
			onBack={back}
			testID="booking-detail-screen"
			footer={
				payUrl ? (
					<SubmitButton label={i18n.t("Booking.holdPay")} onPress={() => void pay(payUrl)} testID="booking-pay" />
				) : null
			}>
			{() => (
				<>
					{isStale ? <Notice>{i18n.t("Booking.listStale")}</Notice> : null}
					<View style={styles.heading}>
						<View style={styles.status}>
							<StatusIcon size={28} color={isEnded && !isVisited(booking) ? colors.textSecondary : colors.brand} />
							<Text {...localeTextProps(i18n.locale, styles.title)} accessibilityRole="header" testID="booking-status">
								{i18n.t(`Booking.${heading.title}`)}
							</Text>
						</View>
						{heading.body ? <Text style={styles.text}>{i18n.t(`Booking.${heading.body}`)}</Text> : null}
						{booking.status === "hold" && payment ? (
							<Text style={styles.text}>
								{i18n.t("Booking.holdBody", { time: format.moment(payment.expiresMs, booking.timeZone) })}
							</Text>
						) : null}
						{booking.settlement ? <Settlement value={booking.settlement} /> : null}
						{isNew && isComing ? <Text style={styles.text}>{i18n.t("Booking.keepApp")}</Text> : null}
					</View>
					{booking.isPractice ? <Notice>{i18n.t("Booking.practice")}</Notice> : null}

					<Panel testID="booking-card">
						<StoreLine api={api} storeName={booking.storeName} restaurantId={restaurantId} />
						<Facts
							items={[
								...fact("when", format.dateTime(booking.startMs, booking.timeZone), true),
								...fact(
									"party",
									booking.childCount > 0
										? i18n.t("Booking.partyChildren", { n: booking.partySize, c: booking.childCount })
										: format.people(booking.partySize),
								),
								...fact("course", booking.courses.map(({ name }) => name).join(separator)),
								...fact("seat", booking.seatType?.name),
								...fact("name", booking.guestName),
								...fact("allergies", booking.allergies.map(wishText).join(separator)),
								...fact("occasion", booking.occasion && wishText(booking.occasion)),
								...fact("request", booking.request),
								...fact("code", booking.code),
							]}
						/>
					</Panel>

					{attached.data ? <AttachedCoupon coupon={attached.data.coupon} /> : null}

					{(!isNew && canConfirmVisit(booking, nowMs)) ||
					(reply === "visit" && isComing && !booking.isGuestConfirmed) ? (
						<VisitConfirm api={api} token={token} isAnswered={reply === "visit"} onSent={onChanged} />
					) : null}

					{isComing ? (
						<View>
							<ActionRow
								icon={CalendarPlus}
								text={i18n.t("Booking.calendar")}
								onPress={() => {
									void addToCalendar(
										{
											uid: `${booking.id}@nanitabeyo`,
											title: `${booking.storeName} (${format.people(booking.partySize)})`,
											startMs: booking.startMs,
											endMs: booking.endMs,
											location: [booking.storeName, booking.storeAddress].filter(Boolean).join(" "),
											details: i18n.t("Booking.calendarNote", { code: booking.code }),
										},
										`booking-${booking.code}.ics`,
									).catch(() => showSnackbar(i18n.t("Booking.calendarFailed")));
								}}
								testID="booking-calendar"
							/>
							<ActionRow
								icon={MapPin}
								text={i18n.t("Booking.map")}
								role="link"
								isLast
								onPress={() => void openExternalUrl(mapUrl(booking))}
								testID="booking-map"
							/>
						</View>
					) : null}

					{canSayLate(booking, nowMs) ? (
						<LateChips api={api} token={token} booking={booking} onSent={onChanged} />
					) : null}

					{isComing ? (
						<Block icon={CalendarClock} title={i18n.t("Booking.policyTitle")}>
							<View style={styles.policy}>
								<Text {...localeTextProps(i18n.locale, styles.text)}>
									{booking.canChange || booking.canCancel
										? i18n.t("Booking.selfUntil", {
												deadline: format.moment(booking.changeDeadlineMs, booking.timeZone),
											})
										: i18n.t("Booking.deadlinePassed")}
								</Text>
								{booking.cancelPolicyText ? (
									<Text {...localeTextProps(i18n.locale, styles.text)}>{booking.cancelPolicyText}</Text>
								) : null}
							</View>
							<View>
								{booking.canChange ? (
									<ActionRow
										icon={CalendarClock}
										text={i18n.t("Booking.changeTime")}
										onPress={() => setMode("change")}
										testID="booking-change"
									/>
								) : null}
								{storePhone ? <CallStore phone={storePhone} isLast={!booking.canCancel} /> : null}
								{booking.canCancel ? (
									<ActionRow
										icon={CalendarX}
										tone="danger"
										text={i18n.t("Booking.cancel")}
										isLast
										onPress={() => setMode("cancel")}
										testID="booking-cancel"
									/>
								) : null}
							</View>
						</Block>
					) : null}

					{isVisited(booking) && restaurantId ? (
						<View style={styles.review}>
							<Text style={styles.text}>{i18n.t("Booking.reviewBody")}</Text>
							<ActionRow
								icon={Camera}
								text={i18n.t("Booking.review")}
								isLast
								onPress={() => onReview(restaurantId)}
								testID="booking-review"
							/>
						</View>
					) : null}
					{isEnded && storeKey ? (
						<ActionRow
							icon={RotateCcw}
							text={i18n.t("Booking.again")}
							isLast
							onPress={() => onStore(storeKey)}
							testID="booking-again"
						/>
					) : null}
				</>
			)}
		</BookingFrame>
	);
}

const createStyles = (c: Palette) =>
	StyleSheet.create({
		heading: { gap: 6 },
		status: { flexDirection: "row", alignItems: "center", gap: 10 },
		title: { flex: 1, fontSize: 20, lineHeight: 28, fontWeight: "700", color: c.textPrimary },
		text: { fontSize: 14, lineHeight: 21, color: c.textSecondaryStrong },
		policy: { gap: 4 },
		review: { gap: 4 },
	});
