import type { GuestCreateResult } from "@shared/contracts/guestBooking";
import { remainingUntil } from "@shared/domain/guestBooking";
import * as Crypto from "expo-crypto";
import React, { useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";
import { ProseText } from "@/components/BalancedText";
import type { Palette } from "@/constants/Palette";
import { useThemedStyles } from "@/contexts/ThemeProvider";
import { Notice, SecondaryButton, TextLink } from "@/features/booking/components/parts";
import { StoreLine } from "@/features/booking/components/StoreLine";
import { SubmitButton } from "@/features/booking/components/SubmitButton";
import type { BookingApi } from "@/features/booking/hooks/useBookingApi";
import { useLoad } from "@/features/booking/hooks/useLoad";
import { useNow } from "@/features/booking/hooks/useNow";
import { useBookingFormat } from "@/features/booking/lib/format";
import { bookingProblem, isNotFound } from "@/features/booking/lib/problem";
import type { MyWait } from "@/features/booking/stores/useBookingsStore";
import { localeTextProps } from "@/features/restaurant/lib/writingDirection";
import i18n from "@/lib/i18n";

/** キャンセル待ち 1 件。予約の一覧と同じ行に、取り消しの操作を添える。席が空いたら、この行から予約できる */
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
	const [from, to] = [wait.fromMs, wait.toMs].map((ms) =>
		ms === null ? null : format.clock(format.split(ms, wait.timeZone).minute),
	);
	const range = !from || !to ? null : from === to ? from : i18n.t("Booking.waitTimes", { from, to });
	const state = { waiting: "waitingShort", notified: "waitOffer", closed: "waitClosed", booked: "waitBooked" }[status];
	return (
		<View style={styles.row} testID={`waiting-${saved.id}`}>
			<StoreLine
				api={api}
				restaurantId={wait.restaurantId ?? null}
				title={[format.date(wait.date), range].filter(Boolean).join(" ")}
				storeName={wait.storeName}
				note={[format.people(wait.partySize), i18n.t(`Booking.${state}`)].join(i18n.t("Booking.listSeparator"))}
			/>
			{problem !== null ? <Notice tone="danger">{bookingProblem(problem)}</Notice> : null}
			{offer ? (
				<>
					<ProseText {...localeTextProps(i18n.locale, styles.offer)}>
						{i18n.t("Booking.waitOfferBody", {
							time: format.dateTime(offer.startMs, wait.timeZone),
							left: format.left(offer.expiresMs, now),
						})}
					</ProseText>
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
				<TextLink label={i18n.t("Booking.remove")} onPress={onGone} testID="waiting-remove" />
			) : isLeaving ? (
				<View style={styles.leaving}>
					<ProseText {...localeTextProps(i18n.locale, styles.offer)}>{i18n.t("Booking.waitLeaveBody")}</ProseText>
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
				<TextLink label={i18n.t("Booking.waitLeave")} onPress={() => setIsLeaving(true)} testID="waiting-leave" />
			)}
		</View>
	);
}

const createStyles = (c: Palette) =>
	StyleSheet.create({
		// 下の余白は、最後の行（押せる高さ 44 の文字）が持つ
		row: { gap: 8, paddingTop: 12, borderBottomWidth: 1, borderBottomColor: c.divider },
		offer: { fontSize: 14, lineHeight: 21, color: c.textPrimaryAlt },
		leaving: { gap: 10, paddingBottom: 12 },
		buttons: { flexDirection: "row", gap: 8 },
		grow: { flex: 1 },
	});
