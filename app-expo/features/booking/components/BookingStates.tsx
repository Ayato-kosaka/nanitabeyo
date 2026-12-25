import type { GuestBookingPage } from "@shared/contracts/guestBooking";
import { CalendarOff, Phone, type LucideIcon } from "lucide-react-native";
import React, { type ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import { BalancedText } from "@/components/BalancedText";
import { RetryButton } from "@/components/RetryButton";
import { ScreenHeader } from "@/components/ScreenHeader";
import { SkeletonShimmer } from "@/components/SkeletonShimmer";
import type { Palette } from "@/constants/Palette";
import { useAppTheme, useThemedStyles } from "@/contexts/ThemeProvider";
import { BookingFrame } from "@/features/booking/components/BookingFrame";
import { useCallStore } from "@/features/booking/components/CallStore";
import { SecondaryButton } from "@/features/booking/components/parts";
import { StoreLine } from "@/features/booking/components/StoreLine";
import { SubmitButton } from "@/features/booking/components/SubmitButton";
import type { BookingApi } from "@/features/booking/hooks/useBookingApi";
import { useDayWidth } from "@/features/booking/hooks/useDayWidth";
import { useBookingFormat } from "@/features/booking/lib/format";
import { bookingProblem } from "@/features/booking/lib/problem";
import i18n from "@/lib/i18n";

type Frame = { title: string; onBack: () => void; testID: string };

/** 画面の中身が無い状態の本文。見出し・説明・次にできる操作を 1 つ */
export function StateBody({
	icon: Icon,
	title,
	description,
	children,
	testID,
}: {
	icon?: LucideIcon;
	title: string;
	description?: string;
	children?: ReactNode;
	testID?: string;
}) {
	const styles = useThemedStyles(createStyles);
	const { colors } = useAppTheme();
	return (
		<View style={styles.state} testID={testID}>
			{Icon ? <Icon size={32} color={colors.textTertiary} /> : null}
			<BalancedText style={[styles.stateTitle, styles.centered]} accessibilityRole="header">
				{title}
			</BalancedText>
			{description ? <BalancedText style={[styles.stateText, styles.centered]}>{description}</BalancedText> : null}
			{children ? <View style={styles.stateAction}>{children}</View> : null}
		</View>
	);
}

/** 読み込みの失敗。切断・混雑・障害を分けて案内し、その場で読み込み直せるようにする */
export function LoadFailure({ error, onRetry, testID }: { error: unknown; onRetry: () => void; testID?: string }) {
	const styles = useThemedStyles(createStyles);
	return (
		<View style={styles.state} testID={testID}>
			<BalancedText
				style={[styles.failure, styles.centered]}
				accessibilityRole="alert"
				accessibilityLiveRegion="polite">
				{bookingProblem(error)}
			</BalancedText>
			<View style={styles.stateAction}>
				<RetryButton onPress={onRetry} testID={testID ? `${testID}-retry` : undefined} />
			</View>
		</View>
	);
}

/** 対象が見つからない。戻る操作だけを示す */
export function MissingBody({
	message,
	description,
	onBack,
	testID,
}: {
	message: string;
	description?: string;
	onBack: () => void;
	testID: string;
}) {
	return (
		<StateBody title={message} description={description} testID={testID}>
			<SecondaryButton label={i18n.t("Common.back")} onPress={onBack} testID={`${testID}-action`} />
		</StateBody>
	);
}

/** 読み込み中。予約の画面と同じ位置に、店舗・人数・日付・時刻の形を置く。画面名と戻る操作は先に表示する */
export function BookingLoading({ title, onBack, testID }: Frame) {
	const styles = useThemedStyles(createStyles);
	const dayWidth = useDayWidth();
	const chips = (count: number, width: number, height: number) => (
		<View style={styles.chips}>
			{Array.from({ length: count }, (_, index) => (
				<SkeletonShimmer key={index} width={width} height={height} borderRadius={24} />
			))}
		</View>
	);
	return (
		<View style={styles.screen}>
			<ScreenHeader title={title} onPressBack={onBack} testID={testID} />
			<View style={styles.body} accessibilityLabel={i18n.t("Booking.loading")}>
				<View style={styles.store}>
					<SkeletonShimmer width={60} height={60} borderRadius={20} />
					<SkeletonShimmer width={160} height={20} borderRadius={6} />
				</View>
				<View style={styles.block}>
					<SkeletonShimmer width={72} height={20} borderRadius={6} />
					{chips(6, 58, 44)}
				</View>
				<View style={styles.block}>
					<SkeletonShimmer width={72} height={20} borderRadius={6} />
					{chips(6, dayWidth, 76)}
				</View>
				<View style={styles.block}>
					<SkeletonShimmer width={72} height={20} borderRadius={6} />
					{chips(4, 82, 48)}
					{chips(4, 82, 48)}
				</View>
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
				<LoadFailure error={error} onRetry={onRetry} testID={`${testID}-error`} />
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
				<MissingBody message={message} description={description} onBack={onBack} testID={`${testID}-missing`} />
			</View>
		</View>
	);
}

/** 予約を受け付けていない・停止している店舗。次の操作は、電話か店舗詳細のどちらか 1 つ */
export function BookingClosed({
	title,
	onBack,
	testID,
	api,
	page,
}: Frame & { api: BookingApi; page: GuestBookingPage }) {
	const styles = useThemedStyles(createStyles);
	const { colors } = useAppTheme();
	const format = useBookingFormat();
	const call = useCallStore();
	const isPaused = page.state === "paused";
	// 電話番号の無い店舗では、電話を案内しない
	const notes = (
		isPaused
			? [
					page.pausedUntilMs === null
						? null
						: i18n.t("Booking.pausedUntil", { time: format.moment(page.pausedUntilMs, page.timeZone) }),
					page.storePhone ? i18n.t("Booking.pausedBody") : null,
				]
			: [page.storePhone ? i18n.t("Booking.offBody") : null]
	).filter((note) => note !== null);
	return (
		<BookingFrame
			title={title}
			onBack={onBack}
			testID={testID}
			footer={
				page.storePhone ? (
					<SubmitButton
						label={`${i18n.t("Booking.call")} ${call.textOf(page.storePhone)}`}
						icon={Phone}
						onPress={() => call.open(page.storePhone!)}
						testID="booking-call"
					/>
				) : (
					<SubmitButton label={i18n.t("Booking.toStore")} onPress={onBack} testID="booking-to-store" />
				)
			}>
			{() => (
				<>
					<StoreLine api={api} storeName={page.storeName} restaurantId={page.restaurantId} />
					<View style={styles.closed} testID={`${testID}-closed`}>
						<CalendarOff size={32} color={colors.textTertiary} />
						<BalancedText style={[styles.stateTitle, styles.centered]} accessibilityRole="header">
							{i18n.t(isPaused ? "Booking.pausedTitle" : "Booking.offTitle")}
						</BalancedText>
						{notes.map((note) => (
							<BalancedText key={note} style={[styles.stateText, styles.centered]}>
								{note}
							</BalancedText>
						))}
					</View>
				</>
			)}
		</BookingFrame>
	);
}

const createStyles = (c: Palette) =>
	StyleSheet.create({
		screen: { flex: 1, backgroundColor: c.background },
		body: {
			width: "100%",
			maxWidth: 640,
			alignSelf: "center",
			paddingHorizontal: 16,
			paddingVertical: 20,
			gap: 32,
		},
		store: { flexDirection: "row", alignItems: "center", gap: 12 },
		block: { gap: 16 },
		chips: { flexDirection: "row", gap: 8, overflow: "hidden" },
		center: {
			flex: 1,
			width: "100%",
			maxWidth: 480,
			alignSelf: "center",
			justifyContent: "center",
			padding: 16,
			gap: 16,
		},
		state: { alignItems: "center", gap: 8, paddingHorizontal: 24, paddingVertical: 48 },
		stateTitle: { fontSize: 16, lineHeight: 24, fontWeight: "700", color: c.textPrimaryAlt },
		stateText: { fontSize: 13, lineHeight: 20, color: c.textSecondary },
		stateAction: { marginTop: 8 },
		failure: { fontSize: 14, lineHeight: 22, color: c.textPrimaryAlt },
		centered: { textAlign: "center" },
		closed: { alignItems: "center", gap: 8, paddingHorizontal: 24, paddingVertical: 48 },
	});
