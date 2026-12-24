import type { GuestCalendar } from "@shared/contracts/guestBooking";
import { addDays } from "@shared/domain/serviceDate";
import React, { useEffect, useMemo, useRef, useState } from "react";
import { FlatList, Pressable, StyleSheet, Text } from "react-native";
import type { Palette } from "@/constants/Palette";
import { useThemedStyles } from "@/contexts/ThemeProvider";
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
const CELL = 64;
const GAP = 8;
/** 1 回に聞く日数。先の日は、そこまで送った人の分だけ聞く */
const SPAN = 21;

const daysBetween = (from: string, to: string) =>
	Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

/** 予約を受けている日の帯。満席の日も選べる（近い日の案とキャンセル待ちが、その先にある） */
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
				// 帯の «満席» の印が出ないだけで、日は選べる。時刻の一覧がその日の答えを出す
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
						accessibilityState={{ checked: isSelected, disabled: isClosed }}
						accessibilityLabel={`${format.date(date)} ${note}`.trim()}
						testID={`booking-day-${date}`}
						style={({ pressed }) => [
							styles.day,
							isClosed && styles.dayClosed,
							isSelected && styles.daySelected,
							pressed && styles.pressed,
						]}>
						<Text style={styles.weekday}>{format.weekday(date)}</Text>
						<Text style={[styles.number, isClosed && styles.numberClosed]}>
							{format.day(date, index === 0 || date.endsWith("-01"))}
						</Text>
						<Text style={styles.weekday} numberOfLines={1}>
							{note}
						</Text>
					</Pressable>
				);
			}}
		/>
	);
}

const createStyles = (c: Palette) =>
	StyleSheet.create({
		strip: { gap: GAP },
		day: {
			width: CELL,
			minHeight: 68,
			alignItems: "center",
			justifyContent: "center",
			borderRadius: 12,
			borderWidth: 1,
			borderColor: c.borderNeutral,
			backgroundColor: c.surface,
		},
		dayClosed: { borderColor: c.divider, backgroundColor: c.surfaceSubtle },
		daySelected: { borderWidth: 2, borderColor: c.borderContrast, backgroundColor: c.surfaceSubtle },
		pressed: { opacity: 0.6 },
		weekday: { fontSize: 11, lineHeight: 15, color: c.textSecondary },
		number: { fontSize: 16, lineHeight: 21, fontWeight: "700", color: c.textPrimaryAlt },
		numberClosed: { fontWeight: "400", color: c.textSecondary },
	});
