import { CalendarDays, ChevronDown } from "lucide-react-native";
import React, { useEffect, useRef, useState, type ReactNode } from "react";
import {
	FlatList,
	type NativeScrollEvent,
	type NativeSyntheticEvent,
	Platform,
	Pressable,
	StyleSheet,
	Text,
	View,
} from "react-native";
import type { Palette } from "@/constants/Palette";
import { useAppTheme, useThemedStyles } from "@/contexts/ThemeProvider";
import { MonthSheet } from "@/features/booking/components/MonthSheet";
import { Block, CheckBadge } from "@/features/booking/components/parts";
import type { BookingApi, PartyChoice } from "@/features/booking/hooks/useBookingApi";
import { SPAN, useDayStates } from "@/features/booking/hooks/useDayStates";
import { dayNoteOf, isClosedDay } from "@/features/booking/lib/day";
import { GAP, INSET, useDayWidth } from "@/features/booking/hooks/useDayWidth";
import { useBookingFormat } from "@/features/booking/lib/format";
import { useHaptics } from "@/hooks/useHaptics";
import i18n from "@/lib/i18n";
import { isRtlLocale } from "@/lib/rtlLocales";

/**
 * 来店日のまとまり。予約を受け付けている日を横に並べる。満席の日も選べる（近い日の候補とキャンセル待ちを、その先で示す）。
 *
 * #2236 【設計】
 * - 枠は選択中の日だけに付ける。すべての日を枠や灰色の地で囲むと、選択中の日と主ボタンが目立たない
 * - 横に送っても何月かが分かるように、見出しの右に年月を表示し続ける。押すと月のカレンダーから選べる
 */
export function DayPicker({
	api,
	storeKey,
	party,
	firstDate,
	lastDate,
	value,
	keepOpen,
	onChange,
	children,
}: {
	api: BookingApi;
	storeKey: string;
	party: PartyChoice;
	firstDate: string;
	lastDate: string;
	value: string | null;
	/** 受付の外でも選べる日。変更の画面の «いまの予約の日» */
	keepOpen?: string;
	onChange: (date: string) => void;
	children?: ReactNode;
}) {
	const styles = useThemedStyles(createStyles);
	const { colors } = useAppTheme();
	const { lightImpact, selectionChanged } = useHaptics();
	const format = useBookingFormat();
	const { dates, states, want } = useDayStates({ api, storeKey, party, firstDate, lastDate });
	const [isOpen, setIsOpen] = useState(false);
	const cell = useDayWidth();
	const step = cell + GAP;
	const list = useRef<FlatList<string>>(null);
	const chosen = value ? dates.indexOf(value) : -1;
	/** 帯の左端に見えている日 */
	const [leading, setLeading] = useState(0);

	useEffect(() => {
		// 選んである日が先にあれば、そこまで聞く
		if (chosen >= 0) want(chosen + SPAN);
	}, [chosen, want]);
	useEffect(() => {
		if (chosen < 0) return;
		setLeading(chosen);
		// 選んだ日を左へ寄せ、前の日の端を少し残す（まだ前があると分かるように）
		const offset = chosen === 0 ? 0 : INSET + step * chosen - cell / 2;
		// ブラウザは、右から左の並びの位置を負の数で扱う
		const sign = Platform.OS === "web" && isRtlLocale(i18n.locale) ? -1 : 1;
		list.current?.scrollToOffset({ offset: offset * sign, animated: false });
	}, [cell, chosen, step]);
	const track = ({ nativeEvent }: NativeSyntheticEvent<NativeScrollEvent>) => {
		const index = Math.ceil((Math.abs(nativeEvent.contentOffset.x) - INSET - cell / 2) / step);
		setLeading(Math.min(Math.max(index, 0), dates.length - 1));
	};

	const month = format.month(dates[leading] ?? firstDate);
	return (
		<Block
			icon={CalendarDays}
			title={i18n.t("Booking.date")}
			aside={
				<Pressable
					onPress={() => {
						lightImpact();
						setIsOpen(true);
					}}
					accessibilityRole="button"
					accessibilityLabel={`${month} ${i18n.t("Booking.openCalendar")}`}
					style={({ pressed }) => [styles.month, pressed && styles.pressed]}
					testID="booking-month">
					<Text style={styles.monthText}>{month}</Text>
					<ChevronDown size={16} color={colors.textSecondary} />
				</Pressable>
			}>
			<FlatList
				ref={list}
				horizontal
				data={dates}
				keyExtractor={(date) => date}
				extraData={[states, value, cell]}
				showsHorizontalScrollIndicator={false}
				style={styles.list}
				contentContainerStyle={styles.strip}
				getItemLayout={(_, index) => ({ length: step, offset: INSET + step * index, index })}
				initialNumToRender={8}
				onEndReachedThreshold={1}
				onEndReached={() => want(states.size + SPAN)}
				onScroll={track}
				scrollEventThrottle={32}
				accessibilityRole="radiogroup"
				accessibilityLabel={i18n.t("Booking.date")}
				testID="booking-days"
				renderItem={({ item: date, index }) => {
					const state = states.get(date);
					const isClosed = date !== keepOpen && isClosedDay(state);
					const isSelected = date === value;
					const isMonthStart = date.endsWith("-01");
					const note = dayNoteOf(state);
					return (
						<View>
							{isMonthStart && index > 0 ? (
								<View style={styles.monthLine} testID={`booking-month-line-${date}`} />
							) : null}
							<Pressable
								onPress={() => {
									selectionChanged();
									onChange(date);
								}}
								disabled={isClosed}
								accessibilityRole="radio"
								accessibilityState={{ disabled: isClosed }}
								aria-checked={isSelected}
								accessibilityLabel={`${format.date(date)} ${note}`.trim()}
								testID={`booking-day-${date}`}
								style={({ pressed }) => [
									styles.day,
									{ width: cell },
									isSelected && styles.daySelected,
									pressed && styles.pressed,
								]}>
								<Text style={[styles.weekday, isClosed && styles.closed]}>{format.weekday(date)}</Text>
								<Text style={[styles.number, state === "full" && styles.numberFull, isClosed && styles.closed]}>
									{format.day(date, index === 0 || isMonthStart)}
								</Text>
								<Text
									style={[styles.note, state === "few" && styles.few, state === "full" && styles.full]}
									numberOfLines={1}>
									{note}
								</Text>
								{isSelected ? <CheckBadge size={20} /> : null}
							</Pressable>
						</View>
					);
				}}
			/>
			{children}
			{isOpen ? (
				<MonthSheet
					dates={dates}
					states={states}
					value={value}
					initialMonth={(value ?? dates[leading] ?? firstDate).slice(0, 7)}
					keepOpen={keepOpen}
					onWant={want}
					onPick={(date) => {
						setIsOpen(false);
						onChange(date);
					}}
					onClose={() => setIsOpen(false)}
				/>
			) : null}
		</Block>
	);
}

const createStyles = (c: Palette) =>
	StyleSheet.create({
		// 見出しの行（高さ 22）を変えずに、押せる高さを 44 にする
		month: { flexDirection: "row", alignItems: "center", gap: 2, minHeight: 44, marginVertical: -11 },
		monthText: { fontSize: 13, lineHeight: 18, color: c.textSecondary },
		list: { marginHorizontal: -INSET },
		// 上下の余白は、選択中のチェックが切れないため
		strip: { gap: GAP, paddingVertical: 6, paddingHorizontal: INSET },
		monthLine: { position: "absolute", start: -GAP / 2, top: 8, bottom: 8, width: 1, backgroundColor: c.borderFaint },
		day: {
			minHeight: 76,
			alignItems: "center",
			justifyContent: "center",
			gap: 2,
			borderRadius: 16,
			borderWidth: 2,
			borderColor: "transparent",
			overflow: "visible",
		},
		daySelected: { borderColor: c.borderContrast, backgroundColor: c.surfaceSelected },
		pressed: { opacity: 0.6 },
		weekday: { fontSize: 12, lineHeight: 16, fontWeight: "600", color: c.textSecondary },
		number: { fontSize: 18, lineHeight: 24, fontWeight: "700", color: c.textPrimary },
		// 補足の無い日も 1 行分の高さを取り、日付の位置をそろえる
		note: { minHeight: 14, fontSize: 10, lineHeight: 14, color: c.textSecondary },
		few: { fontWeight: "600", color: c.warningText },
		// 満席の日も押せる（近い日の候補とキャンセル待ちを示すため）。空きのある日とは文字の色と太さで分ける
		numberFull: { color: c.textSecondary },
		full: { fontWeight: "700" },
		closed: { fontWeight: "400", color: c.textTertiary },
	});
