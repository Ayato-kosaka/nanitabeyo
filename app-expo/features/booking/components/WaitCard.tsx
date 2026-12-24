import type { GuestCreateResult } from "@shared/contracts/guestBooking";
import { remainingUntil } from "@shared/domain/guestBooking";
import * as Crypto from "expo-crypto";
import React, { useEffect, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import type { Palette } from "@/constants/Palette";
import { useThemedStyles } from "@/contexts/ThemeProvider";
import { Notice, SecondaryButton } from "@/features/booking/components/parts";
import { SubmitButton } from "@/features/booking/components/SubmitButton";
import type { BookingApi } from "@/features/booking/hooks/useBookingApi";
import { useLoad } from "@/features/booking/hooks/useLoad";
import { useNow } from "@/features/booking/hooks/useNow";
import { useBookingFormat } from "@/features/booking/lib/format";
import { bookingProblem, isNotFound } from "@/features/booking/lib/problem";
import type { MyWait } from "@/features/booking/stores/useBookingsStore";
import { localeTextProps } from "@/features/restaurant/lib/writingDirection";
import i18n from "@/lib/i18n";

/** キャンセル待ち 1 件。空いたら、このカードの中で 1 回押せば予約になる */
export function WaitCard({
	api,
	wait: saved,
	round,
	onAccepted,
	onGone,
}: {
	api: BookingApi;
	wait: MyWait;
	/** 一覧を引き下げて読み直すと増える */
	round: number;
	onAccepted: (result: GuestCreateResult) => void;
	/** 終わった待ちを控えから外す */
	onGone: () => void;
}) {
	const styles = useThemedStyles(createStyles);
	const format = useBookingFormat();
	const { data, error, reload } = useLoad(`${saved.id}|${round}`, (signal) => api.wait(saved.token, signal));
	const [id] = useState(() => Crypto.randomUUID());
	const [isLeaving, setIsLeaving] = useState(false);
	const [isBusy, setIsBusy] = useState(false);
	const [problem, setProblem] = useState<unknown>(null);
	const wait = data ?? { ...saved, offer: null };
	const now = useNow(wait.offer !== null);
	const offer = wait.offer && !remainingUntil(wait.offer.expiresMs, now).isOver ? wait.offer : null;
	const status = wait.status === "notified" && !offer ? "waiting" : wait.status;

	// 予約になった待ちは «これから» の一覧に出ている。無くなった待ちと一緒に外す
	const isGone = status === "booked" || isNotFound(error);
	useEffect(() => {
		if (isGone) onGone();
	}, [isGone, onGone]);
	if (isGone) return null;

	const run = async (work: () => Promise<void>) => {
		setIsBusy(true);
		setProblem(null);
		try {
			await work();
		} catch (failure) {
			setProblem(failure);
			reload();
		} finally {
			setIsBusy(false);
		}
	};
	const clocks = [wait.fromMs, wait.toMs].map((ms) =>
		ms === null ? null : format.clock(format.split(ms, wait.timeZone).minute),
	);
	const range =
		clocks[0] === null || clocks[1] === null ? null : clocks[0] === clocks[1] ? clocks[0] : clocks.join(" – ");
	const title = { waiting: "waitingShort", notified: "waitOffer", closed: "waitClosed", booked: "waitBooked" }[status];
	return (
		<View style={styles.card} testID={`waiting-${saved.id}`}>
			<Text style={[styles.status, offer && styles.statusOpen]}>{i18n.t(`Booking.${title}`)}</Text>
			<Text {...localeTextProps(i18n.locale, styles.store)}>{wait.storeName}</Text>
			<Text style={styles.facts}>
				{[format.date(wait.date), range, format.people(wait.partySize)]
					.filter(Boolean)
					.join(i18n.t("Booking.listSeparator"))}
			</Text>
			{problem !== null ? <Notice tone="danger">{bookingProblem(problem)}</Notice> : null}
			{offer ? (
				<>
					<Text style={styles.offer}>
						{i18n.t("Booking.waitOfferBody", {
							time: format.dateTime(offer.startMs, wait.timeZone),
							left: format.left(offer.expiresMs, now),
						})}
					</Text>
					<SubmitButton
						label={i18n.t("Booking.waitAccept")}
						isBusy={isBusy}
						onPress={() =>
							void run(async () => onAccepted(await api.acceptWait(saved.token, { id, startMs: offer.startMs })))
						}
						testID="waiting-accept"
					/>
				</>
			) : null}
			{status === "closed" ? (
				<SecondaryButton label={i18n.t("Booking.remove")} onPress={onGone} />
			) : isLeaving ? (
				<View style={styles.leaving}>
					<Text style={styles.facts}>{i18n.t("Booking.waitLeaveBody")}</Text>
					<View style={styles.buttons}>
						<SecondaryButton label={i18n.t("Common.back")} onPress={() => setIsLeaving(false)} style={styles.grow} />
						<SecondaryButton
							tone="danger"
							label={i18n.t("Booking.waitLeave")}
							isDisabled={isBusy}
							onPress={() =>
								void run(async () => {
									await api.leaveWait(saved.token);
									onGone();
								})
							}
							style={styles.grow}
							testID="waiting-leave-confirm"
						/>
					</View>
				</View>
			) : (
				<SecondaryButton
					tone="danger"
					label={i18n.t("Booking.waitLeave")}
					onPress={() => setIsLeaving(true)}
					testID="waiting-leave"
				/>
			)}
		</View>
	);
}

const createStyles = (c: Palette) =>
	StyleSheet.create({
		card: {
			gap: 8,
			padding: 16,
			borderRadius: 12,
			borderWidth: 1,
			borderColor: c.borderMuted,
			backgroundColor: c.surface,
		},
		status: { fontSize: 13, fontWeight: "600", color: c.textSecondary },
		statusOpen: { fontSize: 16, fontWeight: "700", color: c.textPrimaryAlt },
		store: { fontSize: 16, lineHeight: 23, fontWeight: "700", color: c.textPrimaryAlt },
		facts: { fontSize: 14, lineHeight: 21, color: c.textSecondaryStrong },
		offer: { fontSize: 15, lineHeight: 23, color: c.textPrimaryAlt },
		leaving: { gap: 10 },
		buttons: { flexDirection: "row", gap: 8 },
		grow: { flex: 1 },
	});
