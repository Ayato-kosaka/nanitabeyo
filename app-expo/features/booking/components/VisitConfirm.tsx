import { CalendarCheck } from "lucide-react-native";
import React, { useEffect, useRef, useState } from "react";
import { StyleSheet, Text } from "react-native";
import type { Palette } from "@/constants/Palette";
import { useSnackbar } from "@/contexts/SnackbarProvider";
import { useThemedStyles } from "@/contexts/ThemeProvider";
import { Block, Notice, SecondaryButton } from "@/features/booking/components/parts";
import type { BookingApi } from "@/features/booking/hooks/useBookingApi";
import { bookingProblem } from "@/features/booking/lib/problem";
import i18n from "@/lib/i18n";

/** 来店の予定に変わりがないことを、店へ伝える。変更とキャンセルは、同じ画面の下にある */
export function VisitConfirm({
	api,
	token,
	isAnswered,
	onSent,
}: {
	api: BookingApi;
	token: string;
	/** 通知の «来店する» を選んで開いた。もう一度は選ばせない */
	isAnswered: boolean;
	onSent: () => void;
}) {
	const styles = useThemedStyles(createStyles);
	const { showSnackbar } = useSnackbar();
	const [isBusy, setIsBusy] = useState(false);
	const [problem, setProblem] = useState<unknown>(null);
	const send = async () => {
		setIsBusy(true);
		setProblem(null);
		try {
			await api.reconfirm(token);
			showSnackbar(i18n.t("Booking.visitSent"));
			onSent();
		} catch (error) {
			setProblem(error);
			setIsBusy(false);
		}
	};
	const sendRef = useRef(send);
	sendRef.current = send;
	useEffect(() => {
		if (isAnswered) void sendRef.current();
	}, [isAnswered]);
	return (
		<Block icon={CalendarCheck} title={i18n.t("Booking.visitTitle")} testID="booking-visit">
			<Text style={styles.text}>{i18n.t("Booking.visitBody")}</Text>
			<SecondaryButton
				label={i18n.t("Booking.visitSubmit")}
				onPress={() => void send()}
				isDisabled={isBusy}
				testID="booking-visit-submit"
			/>
			{problem !== null ? <Notice tone="danger">{bookingProblem(problem)}</Notice> : null}
		</Block>
	);
}

const createStyles = (c: Palette) =>
	StyleSheet.create({ text: { fontSize: 14, lineHeight: 21, color: c.textSecondaryStrong } });
