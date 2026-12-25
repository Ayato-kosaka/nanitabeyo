import { ChevronLeft, ChevronRight } from "lucide-react-native";
import React, { useEffect, useMemo, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { BottomSheet } from "@/components/BottomSheet";
import type { Palette } from "@/constants/Palette";
import { useAppTheme, useThemedStyles } from "@/contexts/ThemeProvider";
import type { DayState } from "@/features/booking/hooks/useDayStates";
import { dayNoteOf, isClosedDay, weeksOf } from "@/features/booking/lib/day";
import { useBookingFormat } from "@/features/booking/lib/format";
import { CALENDAR_WEEKDAY_KEYS } from "@/features/myDishes/calendar";
import { withWritingDirection } from "@/features/restaurant/lib/writingDirection";
import { useHaptics } from "@/hooks/useHaptics";
import i18n from "@/lib/i18n";
import { isRtlLocale } from "@/lib/rtlLocales";

/** 月のカレンダーから来店日を選ぶ。離れた日を、横に送り続けずに選べるようにする */
export function MonthSheet({
	dates,
	states,
	value,
	initialMonth,
	keepOpen,
	onWant,
	onPick,
	onClose,
}: {
	/** 予約を受け付けている日。ここに無い日は選べない */
	dates: readonly string[];
	states: ReadonlyMap<string, DayState>;
	value: string | null;
	/** `2027-01` */
	initialMonth: string;
	keepOpen?: string;
	/** 先頭からこの日数までの空き状況を取得する */
	onWant: (count: number) => void;
	onPick: (date: string) => void;
	onClose: () => void;
}) {
	const styles = useThemedStyles(createStyles);
	const { colors } = useAppTheme();
	const { lightImpact, selectionChanged } = useHaptics();
	const format = useBookingFormat();
	const months = useMemo(() => [...new Set(dates.map((date) => date.slice(0, 7)))], [dates]);
	const [index, setIndex] = useState(Math.max(months.indexOf(initialMonth), 0));
	const month = months[index]!;
	const isRtl = isRtlLocale(i18n.locale);
	useEffect(() => {
		onWant(dates.reduce((count, date, at) => (date.startsWith(month) ? at + 1 : count), 0));
	}, [dates, month, onWant]);
	const move = (by: -1 | 1) => {
		const Icon = (by === 1) === isRtl ? ChevronLeft : ChevronRight;
		const next = months[index + by];
		return (
			<Pressable
				onPress={() => {
					lightImpact();
					setIndex(index + by);
				}}
				disabled={!next}
				accessibilityRole="button"
				accessibilityState={{ disabled: !next }}
				accessibilityLabel={next ? format.month(`${next}-01`) : undefined}
				style={({ pressed }) => [styles.move, pressed && styles.pressed]}
				testID={by === 1 ? "booking-month-next" : "booking-month-previous"}>
				<Icon size={22} color={next ? colors.textPrimaryAlt : colors.border} />
			</Pressable>
		);
	};
	return (
		<BottomSheet title={i18n.t("Booking.date")} onClose={onClose} testID="booking-month-sheet">
			<View {...withWritingDirection(isRtl ? "rtl" : "ltr", styles.body)}>
				<View style={styles.header}>
					{move(-1)}
					<Text style={styles.title} accessibilityRole="header" accessibilityLiveRegion="polite">
						{format.month(`${month}-01`)}
					</Text>
					{move(1)}
				</View>
				<View style={styles.week}>
					{CALENDAR_WEEKDAY_KEYS.map((key) => (
						<Text key={key} style={styles.weekday}>
							{i18n.t(`MyDishes.calendar.weekdays.${key}`)}
						</Text>
					))}
				</View>
				<View accessibilityRole="radiogroup" accessibilityLabel={i18n.t("Booking.date")}>
					{weeksOf(month).map((week, row) => (
						<View key={row} style={styles.week}>
							{week.map((date, column) => {
								if (!date) return <View key={column} style={styles.cell} />;
								const state = states.get(date);
								const isClosed = !dates.includes(date) || (date !== keepOpen && isClosedDay(state));
								const isSelected = date === value;
								// «残りわずか» は 1 日分の幅に入らないため点で示し、意味は下の凡例に書く。
								// 休業と受付外は、数字の色で分かる
								const isFew = state === "few" && !isClosed;
								return (
									<Pressable
										key={column}
										onPress={() => {
											selectionChanged();
											onPick(date);
										}}
										disabled={isClosed}
										accessibilityRole="radio"
										accessibilityState={{ disabled: isClosed }}
										aria-checked={isSelected}
										accessibilityLabel={`${format.date(date)} ${dayNoteOf(state)}`.trim()}
										style={({ pressed }) => [styles.cell, pressed && styles.pressed]}
										testID={`booking-month-day-${date}`}>
										{isSelected ? <View style={styles.selected} /> : null}
										<Text style={[styles.number, state === "full" && styles.numberFull, isClosed && styles.closed]}>
											{Number(date.slice(8))}
										</Text>
										<View style={styles.note}>
											{isFew ? <View style={styles.dot} /> : null}
											{state === "full" && !isClosed ? (
												<Text style={styles.noteText} numberOfLines={1}>
													{dayNoteOf(state)}
												</Text>
											) : null}
										</View>
									</Pressable>
								);
							})}
						</View>
					))}
				</View>
				<View style={styles.legend}>
					<View style={styles.dot} />
					<Text style={styles.noteText}>{i18n.t("Booking.dayFew")}</Text>
				</View>
			</View>
		</BottomSheet>
	);
}

const createStyles = (c: Palette) =>
	StyleSheet.create({
		body: { width: "100%", maxWidth: 480, alignSelf: "center", paddingHorizontal: 4 },
		header: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
		title: { fontSize: 16, lineHeight: 22, fontWeight: "700", color: c.textPrimary },
		move: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
		pressed: { opacity: 0.6 },
		week: { flexDirection: "row" },
		weekday: {
			flex: 1,
			paddingVertical: 6,
			fontSize: 12,
			lineHeight: 16,
			fontWeight: "600",
			textAlign: "center",
			color: c.textSecondary,
		},
		cell: {
			flex: 1,
			minHeight: 52,
			alignItems: "center",
			justifyContent: "center",
		},
		// 枠を重ねて描く。日のマスに枠を付けると、その幅だけ «満席» の訳が入らなくなる
		selected: {
			...StyleSheet.absoluteFillObject,
			borderRadius: 12,
			borderWidth: 2,
			borderColor: c.borderContrast,
			backgroundColor: c.surfaceSelected,
		},
		number: { fontSize: 16, lineHeight: 22, fontWeight: "600", color: c.textPrimary },
		// 補足の無い日も 1 行分の高さを取り、数字の位置をそろえる
		note: { height: 14, alignItems: "center", justifyContent: "center" },
		noteText: { fontSize: 11, lineHeight: 14, color: c.textSecondary },
		dot: { width: 6, height: 6, borderRadius: 3, backgroundColor: c.warningText },
		legend: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, paddingTop: 12 },
		numberFull: { color: c.textSecondary },
		closed: { fontWeight: "400", color: c.textTertiary },
	});
