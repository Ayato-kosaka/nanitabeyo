import type { GuestReservation, GuestSettlement } from "@shared/contracts/guestBooking";
import { ALLERGENS, OCCASIONS } from "@shared/domain/guestBooking";
import {
	CalendarClock,
	Camera,
	CircleCheck,
	Clock,
	Phone,
	RotateCcw,
	XCircle,
	type LucideIcon,
} from "lucide-react-native";
import type { ReminderReply } from "@shared/domain/guestNotice";
import { Image } from "expo-image";
import React, { useEffect, useRef, useState } from "react";
import { Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { ActionRow } from "@/components/ActionRow";
import { ProseText } from "@/components/BalancedText";
import type { Palette } from "@/constants/Palette";
import { useSnackbar } from "@/contexts/SnackbarProvider";
import { useAppTheme, useThemedStyles } from "@/contexts/ThemeProvider";
import { BookingFrame } from "@/features/booking/components/BookingFrame";
import { CallStore, useCallStore } from "@/features/booking/components/CallStore";
import { CancelStep } from "@/features/booking/components/CancelStep";
import { ChangeStep } from "@/features/booking/components/ChangeStep";
import { attachedCouponFact } from "@/features/booking/components/Coupons";
import { LateChips } from "@/features/booking/components/LateChips";
import { Facts, Notice, Panel, TextLink, type Fact } from "@/features/booking/components/parts";
import { StoreLine } from "@/features/booking/components/StoreLine";
import { SubmitButton } from "@/features/booking/components/SubmitButton";
import { VisitConfirm } from "@/features/booking/components/VisitConfirm";
import type { BookingApi } from "@/features/booking/hooks/useBookingApi";
import { useLoad } from "@/features/booking/hooks/useLoad";
import { useStepHistory } from "@/features/booking/hooks/useStepHistory";
import { addToCalendar } from "@/features/booking/lib/calendar";
import { bookedTotal } from "@/features/booking/lib/coursePrice";
import { useBookingFormat } from "@/features/booking/lib/format";
import { openPayment } from "@/features/booking/lib/openPayment";
import { canConfirmVisit, canSayLate, headingOf, isUpcoming, isVisited } from "@/features/booking/lib/status";
import { useHaptics } from "@/hooks/useHaptics";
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
			<ProseText style={styles.text}>{fee}</ProseText>
			{value.refundMinor > 0 ? (
				<ProseText style={styles.text}>
					{`${i18n.t("Booking.cancelRefund", { amount: money(value.refundMinor) })}\n${i18n.t("Booking.refundNote")}`}
				</ProseText>
			) : null}
		</View>
	);
}

/** 状態の見出しに添えるアイコン。確定・手続き中や確認待ち・終了の 3 種類 */
const statusIcon = ({ status }: GuestReservation): LucideIcon =>
	["cancelled", "no_show"].includes(status) ? XCircle : ["hold", "requested"].includes(status) ? Clock : CircleCheck;

/** カードの下端に並べる、来店の準備の操作 */
function CardButton({
	label,
	role = "button",
	onPress,
	testID,
}: {
	label: string;
	role?: "button" | "link";
	onPress: () => void;
	testID: string;
}) {
	const styles = useThemedStyles(createStyles);
	const { lightImpact } = useHaptics();
	return (
		<Pressable
			onPress={() => {
				lightImpact();
				onPress();
			}}
			accessibilityRole={role}
			accessibilityLabel={label}
			style={({ pressed }) => [styles.cardButton, pressed && styles.pressed]}
			testID={testID}>
			<Text style={styles.cardButtonLabel}>{label}</Text>
		</Pressable>
	);
}

/**
 * 予約 1 件。
 *
 * #2236 【設計】通常は、予約内容のカード 1 枚と、その下の変更・キャンセルだけにする。
 * - 大きな見出しは、状態が変わった直後（確定・キャンセル）と、来店の後・手続きの途中だけに出す。
 *   確定している間は、カードの最上部に「予約確定」と小さく書く
 * - クーポンは予約の内容の 1 つなので、カードの項目にする
 * - 来店の準備（カレンダー・地図）は、カードの下端に等幅のボタンで置く
 * - 予約の変更と電話は、同じ様式の行にする。キャンセルだけは、離した位置の文字の操作にする
 */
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
	const call = useCallStore();
	// 予約した直後だけ、選んだコースの写真を大きく見せる。写真は予約の応答に無いため、店舗の予約の情報から取る
	const photoKey = isNew && booking.courses.length > 0 ? booking.storeKey : null;
	const { data: photoPage } = useLoad(photoKey, (signal) => api.page(photoKey!, signal));
	const photoUrl = photoPage?.courses.find(({ id }) => id === booking.courses[0]?.courseId)?.imageUrls[0];
	const attached = useLoad(token, (signal) => api.coupon(token, signal));
	const {
		step: mode,
		open,
		back,
	} = useStepHistory<"view" | "change" | "cancel">({
		initial: reply === "cancel" && booking.canCancel ? ["view", "cancel"] : ["view"],
		onLeave: onBack,
		canReopen: (next) => (next === "change" ? booking.canChange : booking.canCancel),
	});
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
					open();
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
					open();
					attached.reload();
					onChanged();
				}}
			/>
		);

	const nowMs = Date.now();
	const heading = headingOf(booking, isNew);
	const isSettled = booking.status === "confirmed" && !isNew;
	const isComing = isUpcoming(booking, nowMs) && booking.status !== "hold";
	const isEnded = !isComing && booking.status !== "hold";
	const { payment, restaurantId, storeKey, storePhone } = booking;
	const StatusIcon = statusIcon(booking);
	const separator = i18n.t("Booking.listSeparator");
	const fact = (key: string, value: string | null | undefined, more?: Partial<Fact>): Fact[] =>
		value ? [{ label: i18n.t(`Booking.${key}`), value, ...more }] : [];
	const price = bookedTotal(booking.courses);
	const priceText = price && format.money(price.total, price.currency);
	// 1 名単位のコースだけ、何名分の金額かを添える
	const isForEach = booking.courses.every(({ quantity }) => quantity === booking.partySize && quantity > 1);
	const priceNote =
		priceText && isForEach
			? i18n.t("Booking.priceFor", { price: priceText, people: format.people(booking.partySize) })
			: (priceText ?? undefined);

	const saveToCalendar = () =>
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
					{isSettled ? null : (
						<View style={styles.heading}>
							<View style={styles.status}>
								<StatusIcon size={28} color={isEnded && !isVisited(booking) ? colors.textSecondary : colors.brand} />
								<Text
									{...localeTextProps(i18n.locale, styles.title)}
									accessibilityRole="header"
									testID="booking-status">
									{i18n.t(`Booking.${heading.title}`)}
								</Text>
							</View>
							{heading.body ? <ProseText style={styles.text}>{i18n.t(`Booking.${heading.body}`)}</ProseText> : null}
							{booking.status === "hold" && payment ? (
								<ProseText style={styles.text}>
									{i18n.t("Booking.holdBody", { time: format.moment(payment.expiresMs, booking.timeZone) })}
								</ProseText>
							) : null}
							{booking.settlement ? <Settlement value={booking.settlement} /> : null}
							{isNew && isComing ? <ProseText style={styles.text}>{i18n.t("Booking.keepApp")}</ProseText> : null}
						</View>
					)}
					{booking.isPractice ? <Notice>{i18n.t("Booking.practice")}</Notice> : null}

					<Panel testID="booking-card">
						{photoUrl ? (
							<Image source={{ uri: photoUrl }} style={styles.photo} contentFit="cover" alt="" testID="booking-photo" />
						) : null}
						{isSettled ? (
							<View style={styles.settled}>
								<CircleCheck size={16} color={colors.brand} />
								<Text {...localeTextProps(i18n.locale, styles.settledText)} testID="booking-status">
									{i18n.t("Booking.confirmed")}
								</Text>
							</View>
						) : null}
						<StoreLine api={api} storeName={booking.storeName} restaurantId={restaurantId} hasThumbnail={!photoUrl} />
						<Facts
							items={[
								...fact("when", format.dateTime(booking.startMs, booking.timeZone), { isStrong: true }),
								...fact(
									"party",
									booking.childCount > 0
										? i18n.t("Booking.partyChildren", { n: booking.partySize, c: booking.childCount })
										: format.people(booking.partySize),
								),
								...fact("course", booking.courses.map(({ name }) => name).join(separator), { note: priceNote }),
								...fact("seat", booking.seatType?.name),
								...attachedCouponFact(attached.data?.coupon, format),
								...fact("name", booking.guestName),
								...fact("allergies", booking.allergies.map(wishText).join(separator)),
								...fact("occasion", booking.occasion && wishText(booking.occasion)),
								...fact("request", booking.request),
								...fact("code", booking.code),
							]}
						/>
						{isComing ? (
							<View style={styles.cardButtons}>
								<CardButton label={i18n.t("Booking.calendar")} onPress={saveToCalendar} testID="booking-calendar" />
								<CardButton
									label={i18n.t("Restaurant.detail.openInGoogleMaps")}
									role="link"
									onPress={() => void openExternalUrl(mapUrl(booking))}
									testID="booking-map"
								/>
							</View>
						) : null}
					</Panel>

					{(!isNew && canConfirmVisit(booking, nowMs)) ||
					(reply === "visit" && isComing && !booking.isGuestConfirmed) ? (
						<VisitConfirm api={api} token={token} isAnswered={reply === "visit"} onSent={onChanged} />
					) : null}

					{canSayLate(booking, nowMs) ? (
						<LateChips api={api} token={token} booking={booking} onSent={onChanged} />
					) : null}

					{isComing ? (
						<View testID="booking-policy-area">
							{booking.canChange ? (
								<ActionRow
									icon={CalendarClock}
									text={i18n.t("Booking.changeTime")}
									isLast={!storePhone}
									onPress={() => open("change")}
									testID="booking-change"
								/>
							) : null}
							{storePhone && (booking.canChange || booking.canCancel) ? (
								<ActionRow
									icon={Phone}
									role="link"
									text={i18n.t("Booking.call")}
									note={call.textOf(storePhone)}
									isLast
									onPress={() => call.open(storePhone)}
									testID="booking-call"
								/>
							) : null}
							<ProseText {...localeTextProps(i18n.locale, styles.policy)}>
								{booking.canChange || booking.canCancel
									? i18n.t("Booking.selfUntil", { deadline: format.moment(booking.changeDeadlineMs, booking.timeZone) })
									: i18n.t("Booking.deadlinePassed")}
							</ProseText>
							{booking.cancelPolicyText ? (
								<ProseText {...localeTextProps(i18n.locale, styles.policy)}>{booking.cancelPolicyText}</ProseText>
							) : null}
							{booking.canCancel ? (
								<View style={styles.cancel}>
									<TextLink
										label={i18n.t("Booking.cancel")}
										tone="danger"
										onPress={() => open("cancel")}
										testID="booking-cancel"
									/>
								</View>
							) : storePhone && !booking.canChange ? (
								// 期限を過ぎた後は、電話だけが残る手段になる
								<CallStore phone={storePhone} />
							) : null}
						</View>
					) : null}

					{isEnded && (storeKey || (isVisited(booking) && restaurantId)) ? (
						<View>
							{isVisited(booking) && restaurantId ? (
								<ActionRow
									icon={Camera}
									text={i18n.t("Booking.review")}
									isLast={!storeKey}
									onPress={() => onReview(restaurantId)}
									testID="booking-review"
								/>
							) : null}
							{storeKey ? (
								<ActionRow
									icon={RotateCcw}
									text={i18n.t("Booking.again")}
									isLast
									onPress={() => onStore(storeKey)}
									testID="booking-again"
								/>
							) : null}
						</View>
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
		settled: { flexDirection: "row", alignItems: "center", gap: 6, marginBottom: -4 },
		settledText: { fontSize: 13, lineHeight: 18, fontWeight: "700", color: c.textStrong },
		policy: { fontSize: 13, lineHeight: 20, color: c.textSecondary },
		// カードの内側の余白（上下 20・左右 16）を打ち消し、カードの上端に幅いっぱいで置く
		photo: {
			height: 160,
			marginTop: -20,
			marginHorizontal: -16,
			borderTopLeftRadius: 12,
			borderTopRightRadius: 12,
			backgroundColor: c.surfacePlaceholder,
		},
		cardButtons: { flexDirection: "row", gap: 8 },
		cardButton: {
			flex: 1,
			minHeight: 44,
			alignItems: "center",
			justifyContent: "center",
			paddingHorizontal: 4,
			paddingVertical: 4,
			borderRadius: 8,
			backgroundColor: c.surfaceSubtle,
		},
		cardButtonLabel: { fontSize: 14, lineHeight: 19, fontWeight: "600", color: c.textPrimaryAlt, textAlign: "center" },
		cancel: { marginTop: 8 },
		pressed: { opacity: 0.6 },
	});
