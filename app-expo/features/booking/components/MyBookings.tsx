import type { GuestCreateResult } from "@shared/contracts/guestBooking";
import { CalendarCheck, History, Hourglass } from "lucide-react-native";
import React, { useState } from "react";
import { RefreshControl, ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { SkeletonShimmer } from "@/components/SkeletonShimmer";
import type { Palette } from "@/constants/Palette";
import { useAppTheme, useThemedStyles } from "@/contexts/ThemeProvider";
import { LoadFailure, StateBody } from "@/features/booking/components/BookingStates";
import { BookingRow } from "@/features/booking/components/BookingRow";
import { Block, Notice, SecondaryButton } from "@/features/booking/components/parts";
import { WaitCard } from "@/features/booking/components/WaitCard";
import type { BookingApi } from "@/features/booking/hooks/useBookingApi";
import { useMyBookings } from "@/features/booking/hooks/useMyBookings";
import { byStart, isUpcoming } from "@/features/booking/lib/status";
import { useBookingsStore } from "@/features/booking/stores/useBookingsStore";
import i18n from "@/lib/i18n";

/** 予約の一覧。キャンセル待ち → これから → これまで */
export function MyBookings({
	api,
	isWaitAdded = false,
	onOpen,
	onAccepted,
	onSearch,
}: {
	api: BookingApi;
	/** キャンセル待ちに登録した直後 */
	isWaitAdded?: boolean;
	onOpen: (id: string) => void;
	onAccepted: (result: GuestCreateResult) => void;
	onSearch: () => void;
}) {
	const styles = useThemedStyles(createStyles);
	const { colors } = useAppTheme();
	const insets = useSafeAreaInsets();
	const { items, waits, isLoading, error, refresh } = useMyBookings(api);
	const removeWait = useBookingsStore((state) => state.removeWait);
	const [round, setRound] = useState(0);
	const [nowMs, setNowMs] = useState(Date.now);
	const isEmpty = items.length === 0 && waits.length === 0;
	const coming = items.filter((item) => isUpcoming(item, nowMs)).sort(byStart(1));
	const past = items.filter((item) => !isUpcoming(item, nowMs)).sort(byStart(-1));
	const reload = () => {
		setNowMs(Date.now());
		setRound((count) => count + 1);
		refresh();
	};

	if (isEmpty && isLoading) {
		return (
			<View style={styles.content} accessibilityLabel={i18n.t("Booking.loading")} testID="bookings-loading">
				{[0, 1, 2].map((key) => (
					<View key={key} style={styles.skeleton}>
						<SkeletonShimmer width="55%" height={20} borderRadius={6} />
						<SkeletonShimmer width="75%" height={16} borderRadius={6} />
						<SkeletonShimmer width="25%" height={14} borderRadius={6} />
					</View>
				))}
			</View>
		);
	}
	if (isEmpty) {
		return (
			<View style={styles.empty}>
				{error ? (
					<LoadFailure error={error} onRetry={reload} testID="bookings-empty" />
				) : (
					<StateBody
						icon={CalendarCheck}
						title={i18n.t("Booking.listEmpty")}
						description={i18n.t("Booking.listEmptyNote")}
						testID="bookings-empty">
						<SecondaryButton
							label={i18n.t("Booking.listEmptyAction")}
							onPress={onSearch}
							testID="bookings-empty-action"
						/>
					</StateBody>
				)}
			</View>
		);
	}
	return (
		<ScrollView
			contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + 32 }]}
			refreshControl={
				<RefreshControl refreshing={isLoading && round > 0} onRefresh={reload} tintColor={colors.textSecondary} />
			}
			testID="bookings-list">
			{isWaitAdded && waits.length > 0 ? (
				<Notice tone="success" testID="bookings-wait-added">
					{i18n.t("Booking.waitAdded")}
				</Notice>
			) : null}
			{error ? <Notice>{i18n.t("Booking.listStale")}</Notice> : null}
			{waits.length > 0 ? (
				<Block icon={Hourglass} title={i18n.t("Booking.listWaiting")}>
					<View>
						{waits.map((wait) => (
							<WaitCard
								key={wait.id}
								api={api}
								wait={wait}
								round={round}
								onAccepted={onAccepted}
								onGone={() => removeWait(wait.id)}
							/>
						))}
					</View>
				</Block>
			) : null}
			{coming.length > 0 ? (
				<Block icon={CalendarCheck} title={i18n.t("Booking.listComing")}>
					<View>
						{coming.map((item) => (
							<BookingRow key={item.id} api={api} booking={item} onPress={() => onOpen(item.id)} />
						))}
					</View>
				</Block>
			) : null}
			{past.length > 0 ? (
				<Block icon={History} title={i18n.t("Booking.listPast")}>
					<View>
						{past.map((item) => (
							<BookingRow key={item.id} api={api} booking={item} onPress={() => onOpen(item.id)} />
						))}
					</View>
				</Block>
			) : null}
		</ScrollView>
	);
}

const createStyles = (_c: Palette) =>
	StyleSheet.create({
		content: { width: "100%", maxWidth: 640, alignSelf: "center", paddingHorizontal: 16, paddingVertical: 20, gap: 32 },
		skeleton: { gap: 8, paddingVertical: 14 },
		empty: { flex: 1, justifyContent: "center", padding: 16 },
	});
