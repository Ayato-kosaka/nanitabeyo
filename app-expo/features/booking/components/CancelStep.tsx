import type { GuestReservation } from "@shared/contracts/guestBooking";
import React, { useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { SkeletonShimmer } from "@/components/SkeletonShimmer";
import type { Palette } from "@/constants/Palette";
import { useThemedStyles } from "@/contexts/ThemeProvider";
import { BookingFrame } from "@/features/booking/components/BookingFrame";
import { Facts, Field, Input, Notice, SecondaryButton } from "@/features/booking/components/parts";
import type { BookingApi } from "@/features/booking/hooks/useBookingApi";
import { useLoad } from "@/features/booking/hooks/useLoad";
import { useBookingFormat } from "@/features/booking/lib/format";
import { bookingProblem, errorCodeOf } from "@/features/booking/lib/problem";
import i18n from "@/lib/i18n";

/** 取り消す前に «いまいくらかかるか» を必ず見せる。見せた額より高くは請求しない（API が断って見せ直す） */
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
	const cancel = async () => {
		if (!data) return;
		setIsBusy(true);
		setProblem(null);
		try {
			await api.cancel(token, { reason: reason.trim() || null, shownFeeMinor: data.fee.feeMinor });
			onCancelled();
		} catch (failure) {
			setProblem(failure);
			if (errorCodeOf(failure) === "FEE_CHANGED") reload();
		} finally {
			setIsBusy(false);
		}
	};
	const money = (amount: number) => format.money(amount, data?.fee.currency ?? "JPY");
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
					<View style={styles.buttons}>
						<SecondaryButton label={i18n.t("Booking.cancelKeep")} onPress={onBack} style={styles.grow} />
						<SecondaryButton
							tone="danger"
							label={i18n.t("Booking.cancelConfirm")}
							onPress={() => void cancel()}
							isDisabled={isBusy || !data}
							style={styles.grow}
							testID="booking-cancel-confirm"
						/>
					</View>
				</>
			}>
			{(focus) => (
				<>
					<Text style={styles.title} accessibilityRole="header">
						{i18n.t("Booking.cancelTitle")}
					</Text>
					<Facts
						items={[
							{ label: i18n.t("Booking.store"), value: booking.storeName },
							{
								label: i18n.t("Booking.when"),
								value: format.dateTime(booking.startMs, booking.timeZone),
								isStrong: true,
							},
							{ label: i18n.t("Booking.party"), value: format.people(booking.partySize) },
						]}
					/>
					<View style={styles.fee} accessibilityLiveRegion="polite">
						{error ? (
							<Notice tone="danger">
								<Text style={styles.problem}>{bookingProblem(error)}</Text>
								<SecondaryButton label={i18n.t("Common.retry")} onPress={reload} />
							</Notice>
						) : !data ? (
							<SkeletonShimmer width="60%" height={22} borderRadius={6} />
						) : (
							<>
								<Text style={[styles.feeText, data.fee.feeMinor > 0 && styles.feeCharged]} testID="booking-cancel-fee">
									{data.fee.feeMinor > 0
										? i18n.t("Booking.cancelFee", { fee: money(data.fee.feeMinor) })
										: i18n.t("Booking.cancelFree")}
								</Text>
								{data.refund.refundMinor > 0 ? (
									<Text style={styles.text}>
										{i18n.t("Booking.cancelRefund", { amount: money(data.refund.refundMinor) })}
									</Text>
								) : null}
								{data.next ? (
									<Text style={styles.text}>
										{i18n.t("Booking.cancelNext", {
											time: format.moment(data.next.fromMs, booking.timeZone),
											fee: money(data.next.feeMinor),
										})}
									</Text>
								) : null}
							</>
						)}
					</View>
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
		title: { fontSize: 18, lineHeight: 26, fontWeight: "700", color: c.textPrimaryAlt },
		text: { fontSize: 14, lineHeight: 21, color: c.textSecondaryStrong },
		fee: { gap: 4, minHeight: 24 },
		feeText: { fontSize: 15, lineHeight: 22, fontWeight: "600", color: c.textPrimaryAlt },
		feeCharged: { fontWeight: "700", color: c.dangerEmphasis },
		problem: { fontSize: 14, lineHeight: 21, color: c.dangerEmphasis },
		buttons: { flexDirection: "row", gap: 8 },
		grow: { flex: 1 },
	});
