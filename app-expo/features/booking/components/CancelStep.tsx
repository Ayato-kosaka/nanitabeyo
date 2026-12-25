import type { GuestReservation } from "@shared/contracts/guestBooking";
import { ReceiptText } from "lucide-react-native";
import React, { useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { ProseText } from "@/components/BalancedText";
import { RetryButton } from "@/components/RetryButton";
import { SkeletonShimmer } from "@/components/SkeletonShimmer";
import type { Palette } from "@/constants/Palette";
import { useThemedStyles } from "@/contexts/ThemeProvider";
import { BookingFrame } from "@/features/booking/components/BookingFrame";
import { Block, Facts, Field, Input, Notice, Panel, SecondaryButton } from "@/features/booking/components/parts";
import { StoreLine } from "@/features/booking/components/StoreLine";
import { SubmitButton } from "@/features/booking/components/SubmitButton";
import type { BookingApi } from "@/features/booking/hooks/useBookingApi";
import { useLoad } from "@/features/booking/hooks/useLoad";
import { bookedTotal } from "@/features/booking/lib/coursePrice";
import { useBookingFormat } from "@/features/booking/lib/format";
import { bookingProblem, errorCodeOf } from "@/features/booking/lib/problem";
import { localeTextProps } from "@/features/restaurant/lib/writingDirection";
import i18n from "@/lib/i18n";

/**
 * 予約のキャンセル。
 *
 * #2236 【設計】キャンセル料を表示するまで、確定のボタンは押せない。取得中・取得の失敗・金額が変わった直後も同じ。
 * 表示した金額より高い額は請求しない（API が受け付けず、新しい金額を表示し直す）。
 */
export function CancelStep({
	api,
	token,
	booking,
	onBack,
	onCancelled,
}: {
	api: BookingApi;
	token: string;
	booking: GuestReservation;
	onBack: () => void;
	onCancelled: () => void;
}) {
	const styles = useThemedStyles(createStyles);
	const format = useBookingFormat();
	const { data, error, reload } = useLoad(`cancel|${booking.id}`, (signal) => api.cancelPreview(token, signal));
	const [reason, setReason] = useState("");
	const [isBusy, setIsBusy] = useState(false);
	const [problem, setProblem] = useState<unknown>(null);
	// 金額が変わったと断られたら、表示中の金額は使えない。新しい金額を読み込むまで確定させない
	const [outdated, setOutdated] = useState<typeof data>(null);
	const quote = error || data === outdated ? null : data;
	const cancel = async () => {
		if (!quote) return;
		setIsBusy(true);
		setProblem(null);
		try {
			await api.cancel(token, { reason: reason.trim() || null, shownFeeMinor: quote.fee.feeMinor });
			onCancelled();
		} catch (failure) {
			setProblem(failure);
			if (errorCodeOf(failure) === "FEE_CHANGED") {
				setOutdated(quote);
				reload();
			}
		} finally {
			setIsBusy(false);
		}
	};
	const money = (amount: number) => format.money(amount, quote?.fee.currency ?? "JPY");
	/** 支払い済みの分では足りず、登録のカードへ請求が発生する */
	const isCharged = quote !== null && quote.fee.feeMinor > 0 && quote.refund.uncollectedMinor > 0;
	/** 料金の根拠。上限額が適用された場合は、割合で説明できないため表示しない */
	const basis =
		quote && quote.fee.feeMinor > 0 && quote.fee.rateBp > 0 && !quote.fee.isCapped
			? i18n.t(bookedTotal(booking.courses)?.total === quote.fee.baseMinor ? "Booking.feeOfCourse" : "Booking.feeOf", {
					base: money(quote.fee.baseMinor),
					n: quote.fee.rateBp / 100,
				})
			: null;
	return (
		<BookingFrame
			title={i18n.t("Booking.cancelHeader")}
			onBack={onBack}
			testID="booking-cancel-screen"
			footer={
				<>
					{problem !== null ? (
						<Notice tone="danger">
							{errorCodeOf(problem) === "FEE_CHANGED" ? i18n.t("Booking.cancelFeeChanged") : bookingProblem(problem)}
						</Notice>
					) : null}
					<SubmitButton
						label={
							isCharged
								? i18n.t("Booking.cancelPay", { fee: money(quote.fee.feeMinor) })
								: i18n.t("Booking.cancelConfirm")
						}
						onPress={() => void cancel()}
						isBusy={isBusy}
						isDisabled={quote === null}
						testID="booking-cancel-confirm"
					/>
					<SecondaryButton label={i18n.t("Booking.cancelKeep")} onPress={onBack} style={styles.keep} />
				</>
			}>
			{(focus) => (
				<>
					<Panel>
						<StoreLine api={api} storeName={booking.storeName} restaurantId={booking.restaurantId} />
						<Facts
							items={[
								{
									label: i18n.t("Booking.when"),
									value: format.dateTime(booking.startMs, booking.timeZone),
									isStrong: true,
								},
								{ label: i18n.t("Booking.party"), value: format.people(booking.partySize) },
							]}
						/>
					</Panel>
					<Block icon={ReceiptText} title={i18n.t("Booking.cancelFeeTitle")}>
						<View style={styles.fee} accessibilityLiveRegion="polite">
							{error ? (
								<Notice tone="danger">
									<ProseText style={styles.problem}>{bookingProblem(error)}</ProseText>
									<RetryButton onPress={reload} testID="booking-cancel-fee-retry" />
								</Notice>
							) : !quote ? (
								<SkeletonShimmer width="40%" height={32} borderRadius={8} />
							) : (
								<>
									<Text style={[styles.amount, quote.fee.feeMinor > 0 && styles.charged]} testID="booking-cancel-fee">
										{quote.fee.feeMinor > 0 ? money(quote.fee.feeMinor) : i18n.t("Booking.feeFree")}
									</Text>
									{basis || isCharged ? (
										<ProseText {...localeTextProps(i18n.locale, styles.text)} testID="booking-cancel-basis">
											{[basis, isCharged ? i18n.t("Booking.feeCollect") : null].filter(Boolean).join("\n")}
										</ProseText>
									) : null}
									{quote.refund.refundMinor > 0 ? (
										<ProseText {...localeTextProps(i18n.locale, styles.text)}>
											{i18n.t("Booking.cancelRefund", { amount: money(quote.refund.refundMinor) })}
										</ProseText>
									) : null}
									{quote.next ? (
										<ProseText {...localeTextProps(i18n.locale, styles.text)}>
											{i18n.t(quote.fee.feeMinor > 0 ? "Booking.cancelNext" : "Booking.feeFreeUntil", {
												time: format.moment(quote.next.fromMs, booking.timeZone),
												fee: money(quote.next.feeMinor),
											})}
										</ProseText>
									) : null}
								</>
							)}
						</View>
					</Block>
					<Field label={i18n.t("Booking.cancelReason")} isOptional onLayout={focus.recordY("request")}>
						<Input
							value={reason}
							onChangeText={setReason}
							onFocus={focus.onFocusFactory("request")}
							accessibilityLabel={i18n.t("Booking.cancelReason")}
							multiline
							maxLength={500}
						/>
					</Field>
				</>
			)}
		</BookingFrame>
	);
}

const createStyles = (c: Palette) =>
	StyleSheet.create({
		fee: { gap: 6, minHeight: 32 },
		amount: { fontSize: 24, lineHeight: 32, fontWeight: "700", color: c.textPrimaryAlt },
		charged: { color: c.dangerEmphasis },
		text: { fontSize: 14, lineHeight: 21, color: c.textSecondaryStrong },
		problem: { fontSize: 14, lineHeight: 21, color: c.dangerEmphasis },
		keep: { borderColor: "transparent", backgroundColor: "transparent" },
	});
