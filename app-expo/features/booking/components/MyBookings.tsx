import type { GuestCreateResult } from "@shared/contracts/guestBooking";
import { CalendarCheck } from "lucide-react-native";
import React, { Fragment, useState } from "react";
import { RefreshControl, ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { EmptyState } from "@/components/EmptyState";
import { RowDivider } from "@/components/Section";
import { SkeletonShimmer } from "@/components/SkeletonShimmer";
import type { Palette } from "@/constants/Palette";
import { useAppTheme, useThemedStyles } from "@/contexts/ThemeProvider";
import { BookingRow } from "@/features/booking/components/BookingRow";
import { Block, Notice } from "@/features/booking/components/parts";
import { WaitRow } from "@/features/booking/components/WaitRow";
import type { BookingApi } from "@/features/booking/hooks/useBookingApi";
import { useMyBookings } from "@/features/booking/hooks/useMyBookings";
import { bookingProblem } from "@/features/booking/lib/problem";
import { byStart, isUpcoming } from "@/features/booking/lib/status";
import { useBookingsStore } from "@/features/booking/stores/useBookingsStore";
import i18n from "@/lib/i18n";

/** 予約の一覧。キャンセル待ち → これから → これまで */
export function MyBookings({
	api,
	onOpen,
	onAccepted,
	onSearch,
}: {
	api: BookingApi;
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
				<EmptyState
					variant="plain"
					icon={<CalendarCheck size={36} color={colors.textTertiary} />}
					message={i18n.t("Booking.listEmpty")}
					description={i18n.t("Booking.listEmptyNote")}
					actionLabel={i18n.t("Booking.listEmptyAction")}
					onAction={onSearch}
					error={error ? bookingProblem(error) : null}
					onRetry={reload}
					testID="bookings-empty"
				/>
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
			{error ? <Notice>{i18n.t("Booking.listStale")}</Notice> : null}
			{waits.length > 0 ? (
				<Block title={i18n.t("Booking.listWaiting")}>
					<View>
						{waits.map((wait, index) => (
							<Fragment key={wait.id}>
								{index > 0 ? <RowDivider inset={false} /> : null}
								<WaitRow
									api={api}
									wait={wait}
									round={round}
									onAccepted={onAccepted}
									onGone={() => removeWait(wait.id)}
								/>
							</Fragment>
						))}
					</View>
				</Block>
			) : null}
			{coming.length > 0 ? (
				<Block title={i18n.t("Booking.listComing")}>
					<View>
						{coming.map((item, index) => (
							<Fragment key={item.id}>
								{index > 0 ? <RowDivider inset={false} /> : null}
								<BookingRow booking={item} onPress={() => onOpen(item.id)} />
							</Fragment>
						))}
					</View>
				</Block>
			) : null}
			{past.length > 0 ? (
				<Block title={i18n.t("Booking.listPast")}>
					<View>
						{past.map((item, index) => (
							<Fragment key={item.id}>
								{index > 0 ? <RowDivider inset={false} /> : null}
								<BookingRow booking={item} onPress={() => onOpen(item.id)} />
							</Fragment>
						))}
					</View>
				</Block>
			) : null}
		</ScrollView>
	);
}

const createStyles = (_c: Palette) =>
	StyleSheet.create({
		content: { width: "100%", maxWidth: 640, alignSelf: "center", padding: 16, gap: 28 },
		skeleton: { gap: 8, paddingVertical: 14 },
		empty: { flex: 1, justifyContent: "center", padding: 16 },
	});
