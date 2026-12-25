import type { GuestReservation } from "@shared/contracts/guestBooking";
import { Clock } from "lucide-react-native";
import React, { useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import type { Palette } from "@/constants/Palette";
import { useThemedStyles } from "@/contexts/ThemeProvider";
import { Block, Chip, Notice, SecondaryButton } from "@/features/booking/components/parts";
import type { BookingApi } from "@/features/booking/hooks/useBookingApi";
import { bookingProblem } from "@/features/booking/lib/problem";
import i18n from "@/lib/i18n";

const MINUTES = [10, 15, 20, 30] as const;

/**
 * 当日の遅刻の連絡。時間を選択した後、ボタンを押した時点で店舗へ送信する。
 *
 * #2236 【設計】送信した連絡は取り消せない。押し間違いがそのまま店舗へ伝わらないように、選択と送信を分ける。
 * 送信した後も、別の時間を選択して送り直せる。
 */
export function LateChips({
	api,
	token,
	booking,
	onSent,
}: {
	api: BookingApi;
	token: string;
	booking: GuestReservation;
	onSent: () => void;
}) {
	const styles = useThemedStyles(createStyles);
	/** 選択しただけで、まだ送信していない時間 */
	const [chosen, setChosen] = useState<number | null>(null);
	const [isBusy, setIsBusy] = useState(false);
	const [problem, setProblem] = useState<unknown>(null);
	const send = async (minutes: number) => {
		setIsBusy(true);
		setProblem(null);
		try {
			await api.late(token, minutes);
			setChosen(null);
			onSent();
		} catch (error) {
			setProblem(error);
		} finally {
			setIsBusy(false);
		}
	};
	return (
		<Block icon={Clock} title={i18n.t("Booking.late")}>
			<Text style={styles.text} accessibilityLiveRegion="polite">
				{booking.lateMinutes ? i18n.t("Booking.lateSent", { n: booking.lateMinutes }) : i18n.t("Booking.lateChoose")}
			</Text>
			<View style={styles.row} accessibilityRole="radiogroup" accessibilityLabel={i18n.t("Booking.late")}>
				{MINUTES.map((minutes) => (
					<Chip
						key={minutes}
						label={i18n.t("Booking.lateMinutes", { n: minutes })}
						isSelected={(chosen ?? booking.lateMinutes) === minutes}
						isDisabled={isBusy}
						onPress={() => setChosen(minutes)}
						role="radio"
						style={styles.chip}
						testID={`booking-late-${minutes}`}
					/>
				))}
			</View>
			{chosen !== null && chosen !== booking.lateMinutes ? (
				<SecondaryButton
					label={i18n.t("Booking.lateSend", { n: chosen })}
					onPress={() => void send(chosen)}
					isDisabled={isBusy}
					testID="booking-late-send"
				/>
			) : null}
			{problem !== null ? <Notice tone="danger">{bookingProblem(problem)}</Notice> : null}
		</Block>
	);
}

const createStyles = (c: Palette) =>
	StyleSheet.create({
		text: { fontSize: 14, lineHeight: 21, color: c.textSecondaryStrong },
		row: { flexDirection: "row", flexWrap: "wrap", gap: 10 },
		chip: { flexGrow: 1, minWidth: 68, paddingHorizontal: 6 },
	});
