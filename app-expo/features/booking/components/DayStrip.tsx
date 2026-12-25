import type { GuestCalendar } from "@shared/contracts/guestBooking";
import { addDays } from "@shared/domain/serviceDate";
import React, { useEffect, useMemo, useRef, useState } from "react";
import { FlatList, Pressable, StyleSheet, Text } from "react-native";
import type { Palette } from "@/constants/Palette";
import { useThemedStyles } from "@/contexts/ThemeProvider";
import { CheckBadge } from "@/features/booking/components/parts";
import type { BookingApi, PartyChoice } from "@/features/booking/hooks/useBookingApi";
import { useBookingFormat } from "@/features/booking/lib/format";
import { isAborted } from "@/features/booking/lib/problem";
import { useHaptics } from "@/hooks/useHaptics";
import i18n from "@/lib/i18n";

type DayState = GuestCalendar["days"][number]["state"];
const NOTES: Partial<Record<DayState, string>> = {
	few: "dayFew",
	full: "dayFull",
	closed: "dayClosed",
	not_open: "dayNotOpen",
};
const CELL = 70;
const GAP = 4;
/** 1 回に聞く日数。先の日は、そこまで送った人の分だけ聞く */
const SPAN = 21;

const daysBetween = (from: string, to: string) =>
	Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

/**
 * 予約を受け付けている日を横に並べる。満席の日も選べる（近い日の候補とキャンセル待ちを、その先で示す）。
 *
 * #2236 【設計】枠は選択中の日だけに付ける。すべての日を枠や灰色の地で囲むと、選択中の日と主ボタンが目立たない。
 */
export function DayStrip({
	api,
	storeKey,
	party,
	firstDate,
	lastDate,
	value,
	keepOpen,
	onChange,
	inset = 16,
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
	/** 画面の左右の余白。帯だけは端まで流す */
	inset?: number;
}) {
	const styles = useThemedStyles(createStyles);
	const { selectionChanged } = useHaptics();
	const format = useBookingFormat();
	const list = useRef<FlatList<string>>(null);
	const total = Math.min(daysBetween(firstDate, lastDate) + 1, 400);
	const dates = useMemo(
		() => Array.from({ length: total }, (_, index) => addDays(firstDate, index)),
		[firstDate, total],
	);
	const partyKey = JSON.stringify(party);
	const chosen = value ? dates.indexOf(value) : -1;

	const [states, setStates] = useState<{ key: string; days: ReadonlyMap<string, DayState> }>({
		key: "",
		days: new Map(),
	});
	const [wanted, setWanted] = useState(SPAN);
	useEffect(() => {
		// 選んである日が先にあれば、そこまで聞く
		if (chosen >= wanted) setWanted(chosen + SPAN);
	}, [chosen, wanted]);
	const latest = useRef(party);
	latest.current = party;
	useEffect(() => {
		const known = states.key === partyKey ? states.days : new Map<string, DayState>();
		const missing = dates.slice(0, wanted).filter((date) => !known.has(date));
		const from = missing[0];
		if (!from) return;
		const controller = new AbortController();
		const to = missing[Math.min(missing.length, 62) - 1]!;
		api
			.calendar(storeKey, latest.current, { from, to }, controller.signal)
			.then(({ days }) => {
				setStates((before) => {
					const next = new Map(before.key === partyKey ? before.days : []);
					for (const date of missing.slice(0, 62)) next.set(date, "available");
					for (const day of days) next.set(day.date, day.state);
					return { key: partyKey, days: next };
				});
			})
			.catch((error: unknown) => {
				// 帯に «満席» が出ないだけで、日は選べる。時刻の一覧がその日の答えを出す
				if (isAborted(error)) return;
			});
		return () => controller.abort();
	}, [api, dates, partyKey, states, storeKey, wanted]);

	useEffect(() => {
		// 選んだ日を左へ寄せ、前の日の端を少し残す（まだ前があると分かるように）
		if (chosen > 0) list.current?.scrollToOffset({ offset: (CELL + GAP) * chosen - CELL / 2, animated: false });
	}, [chosen]);

	return (
		<FlatList
			ref={list}
			horizontal
			data={dates}
			keyExtractor={(date) => date}
			extraData={[states, value]}
			showsHorizontalScrollIndicator={false}
			style={{ marginHorizontal: -inset }}
			contentContainerStyle={[styles.strip, { paddingHorizontal: inset }]}
			getItemLayout={(_, index) => ({ length: CELL + GAP, offset: inset + (CELL + GAP) * index, index })}
			initialNumToRender={8}
			onEndReachedThreshold={1}
			onEndReached={() => setWanted((count) => Math.min(count + SPAN, total))}
			accessibilityRole="radiogroup"
			accessibilityLabel={i18n.t("Booking.date")}
			testID="booking-days"
			renderItem={({ item: date, index }) => {
				const state = states.key === partyKey ? states.days.get(date) : undefined;
				const isClosed = date !== keepOpen && (state === "closed" || state === "not_open");
				const isSelected = date === value;
				const note = state && NOTES[state] ? i18n.t(`Booking.${NOTES[state]}`) : "";
				return (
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
						style={({ pressed }) => [styles.day, isSelected && styles.daySelected, pressed && styles.pressed]}>
						<Text style={[styles.weekday, isClosed && styles.closed]}>{format.weekday(date)}</Text>
						<Text style={[styles.number, state === "full" && styles.numberFull, isClosed && styles.closed]}>
							{format.day(date, index === 0 || date.endsWith("-01"))}
						</Text>
						<Text
							style={[styles.note, state === "few" && styles.few, state === "full" && styles.full]}
							numberOfLines={1}>
							{note}
						</Text>
						{isSelected ? <CheckBadge size={20} /> : null}
					</Pressable>
				);
			}}
		/>
	);
}

const createStyles = (c: Palette) =>
	StyleSheet.create({
		// 上下の余白は、選択中のチェックが切れないため
		strip: { gap: GAP, paddingVertical: 6 },
		day: {
			width: CELL,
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
