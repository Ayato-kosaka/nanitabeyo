import type { GuestBookingPage } from "@shared/contracts/guestBooking";
import React from "react";
import { StyleSheet, View } from "react-native";
import { EmptyState } from "@/components/EmptyState";
import { ScreenHeader } from "@/components/ScreenHeader";
import { SkeletonShimmer } from "@/components/SkeletonShimmer";
import type { Palette } from "@/constants/Palette";
import { useThemedStyles } from "@/contexts/ThemeProvider";
import { CallStore } from "@/features/booking/components/CallStore";
import { useBookingFormat } from "@/features/booking/lib/format";
import { bookingProblem } from "@/features/booking/lib/problem";
import i18n from "@/lib/i18n";

type Frame = { title: string; onBack: () => void; testID: string };

/** 読み込み中。題と戻るは先に出し、中身の場所だけを灰で取っておく */
export function BookingLoading({ title, onBack, testID }: Frame) {
	const styles = useThemedStyles(createStyles);
	return (
		<View style={styles.screen}>
			<ScreenHeader title={title} onPressBack={onBack} testID={testID} />
			<View style={styles.body} accessibilityLabel={i18n.t("Booking.loading")}>
				<SkeletonShimmer width="50%" height={24} borderRadius={6} />
				<SkeletonShimmer width={152} height={48} borderRadius={12} />
				<SkeletonShimmer width="100%" height={68} borderRadius={12} />
				<SkeletonShimmer width="100%" height={104} borderRadius={12} />
			</View>
		</View>
	);
}

export function BookingFailure({
	title,
	onBack,
	testID,
	error,
	onRetry,
}: Frame & { error: unknown; onRetry: () => void }) {
	const styles = useThemedStyles(createStyles);
	return (
		<View style={styles.screen}>
			<ScreenHeader title={title} onPressBack={onBack} testID={testID} />
			<View style={styles.center}>
				<EmptyState
					variant="plain"
					message=""
					error={bookingProblem(error)}
					onRetry={onRetry}
					testID={`${testID}-error`}
				/>
			</View>
		</View>
	);
}

export function BookingMissing({
	title,
	onBack,
	testID,
	message,
	description,
}: Frame & { message: string; description?: string }) {
	const styles = useThemedStyles(createStyles);
	return (
		<View style={styles.screen}>
			<ScreenHeader title={title} onPressBack={onBack} testID={testID} />
			<View style={styles.center}>
				<EmptyState
					variant="plain"
					message={message}
					description={description}
					actionLabel={i18n.t("Common.back")}
					onAction={onBack}
					testID={`${testID}-missing`}
				/>
			</View>
		</View>
	);
}

/** 受けていない・いったん止めている店。行き止まりにせず、電話へつなぐ */
export function BookingClosed({ title, onBack, testID, page }: Frame & { page: GuestBookingPage }) {
	const styles = useThemedStyles(createStyles);
	const format = useBookingFormat();
	const isPaused = page.state === "paused";
	return (
		<View style={styles.screen}>
			<ScreenHeader title={title} onPressBack={onBack} testID={testID} />
			<View style={styles.center}>
				<EmptyState
					variant="plain"
					message={i18n.t(isPaused ? "Booking.pausedTitle" : "Booking.offTitle")}
					description={
						!isPaused
							? i18n.t("Booking.offBody")
							: page.pausedUntilMs === null
								? i18n.t("Booking.pausedBody")
								: i18n.t("Booking.pausedUntil", { time: format.moment(page.pausedUntilMs, page.timeZone) })
					}
					testID={`${testID}-closed`}
				/>
				{page.storePhone ? <CallStore phone={page.storePhone} /> : null}
			</View>
		</View>
	);
}

const createStyles = (c: Palette) =>
	StyleSheet.create({
		screen: { flex: 1, backgroundColor: c.surface },
		body: { width: "100%", maxWidth: 640, alignSelf: "center", padding: 16, gap: 24 },
		center: {
			flex: 1,
			width: "100%",
			maxWidth: 480,
			alignSelf: "center",
			justifyContent: "center",
			padding: 16,
			gap: 16,
		},
	});
