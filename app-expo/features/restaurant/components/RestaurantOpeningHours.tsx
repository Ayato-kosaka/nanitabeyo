/*
#1666 店舗詳細に «通常の 1 週間の営業時間» を出す。

## なぜこの画面に無かったのか

営業時間は **集めるところ**（OSM ローダ / 公式サイトのクローラ）と **絞り込みに使うところ**
（#288 の時間帯フィルタ）が先に出来ていて、**ユーザーが見るところだけが無かった**。
「保存できた」は納品条件ではなく、「保存したものをユーザーが使えた」が納品条件である
（CLAUDE.md「全方位レビュー」の #1375 の事故と同じ形）。

## ⚠️ «営業中» のバッジは出さない

判定（`shared/utils/openingHours.ts` の `resolveOpeningStatus`）は **JST 固定**である。
店ごとのタイムゾーンを解決する仕組みがまだ無く、dev には韓国にある店が居る（#1881）。
JST で «営業中» と書くと、その店では嘘になる。

一方 `opens_at` / `closes_at` は **店の現地時刻**（TIME 型・タイムゾーン無し）なので、
時刻そのものはどの国の店でもそのまま出してよい。だから **一覧だけ**を出す。

## ⚠️ «その曜日に行が無い» は «定休» である。«不明» ではない

これは `resolveOpeningStatus` が既に採っている読み方で、営業時間データが 1 件でもあれば
窓に重ならない日を `closed` と判定する。表示だけ «不明» と書くと、
**絞り込みでは消える店が、詳細では «分からない» と出る**。

営業時間が 1 件も無い店では、**この欄ごと出さない**（「情報なし」とも書かない。
#1667 でレビュー 0 件のときに «何も出さない» と決めたのと同じ扱い）。

## ⚠️ 既定は «畳んだ要約»（2026-09-24 オーナー指摘）

> 既にひらいてるのは NG。UX が悪すぎる。

7 曜日を常時展開していたので、店舗詳細が縦に 9 行占有されていた。既定は
**連続する同じ時間帯をまとめた要約**（たいてい 2〜3 行）にし、押すと 7 曜日の表が開く。

#2404 料理の写真を最初の画面に入れるため、畳んだときは 1 行だけにする。曜日別・臨時の営業・出典は開いた後に出す。

⚠️ **«本日» は、店のタイムゾーンが分かるときだけ書く**（予約の受付から分かる。`timeZone`）。
判定は JST 固定なので（上の注記）、分からない店で «本日 11:00–22:00» と書けば嘘になる。
分からない店では、時差に依存しない曜日のまとめを書く。

⚠️ 開閉は **ナビゲーション扱い**なので赤を使わない（`docs/design-guidelines.md` §1）。
*/

import React, { useMemo, useState, type ReactNode } from "react";
import { View, Text, StyleSheet, Pressable } from "react-native";
import { ChevronDown, ChevronUp, Clock } from "lucide-react-native";
import i18n from "@/lib/i18n";
import { openExternalUrl } from "@/lib/openExternalUrl";
import { useThemedStyles, useAppTheme } from "@/contexts/ThemeProvider";
import { type Palette } from "@/constants/Palette";
import { bookingFormat, type BookingFormat } from "@/features/booking/lib/format";
import { localeTextProps } from "@/features/restaurant/lib/writingDirection";
// ⚠️ 曜日の並び・ラベルはカレンダーと同じものを使う（週の始まりは日曜固定 = §4-1）。
//    ここへ ["月","火",…] を書き写すと、カレンダーと店舗詳細で週の始まりがずれる。
import { CALENDAR_WEEKDAY_KEYS } from "@/features/myDishes/calendar";
import type { GetRestaurantOpeningHoursResponse } from "@shared/api/v1/res";
import { dayOfWeek as weekdayOf } from "@shared/domain/serviceDate";

/*
⚠️ **このコンポーネントは自分で取りに行かない。** 取得は
`features/restaurant/hooks/useRestaurantOpeningHours.ts` が持ち、画面が渡す。
理由はそのファイルの冒頭に書いてある（import グラフに `lib/supabase` が入り、
この画面を描く既存テストが suite ごと落ちた）。
*/
type Props = {
	hours: Hours | null;
	/** 店のタイムゾーン。分かるときだけ渡す */
	timeZone?: string | null;
	/** 幅の狭い端末で、1 行に収めるために文字を小さくする */
	isNarrow?: boolean;
	/** 同じ行の右端に置く操作。営業時間が無い店でも、この行に残る */
	aside?: ReactNode;
};
type Hours = GetRestaurantOpeningHoursResponse;

/** OpenStreetMap のデータを出す画面には、権利者の表示とこのリンクが要る（ODbL） */
const OSM_COPYRIGHT_URL = "https://www.openstreetmap.org/copyright";
const OSM_COPYRIGHT_NOTICE = "© OpenStreetMap contributors";

/** `18:00–02:00` のような日またぎは、閉店側に «翌» を付ける（付けないと 8 時間営業に見える） */
function formatSpan(span: { opensAt: string; closesAt: string; crossesMidnight: boolean }): string {
	const closesAt = span.crossesMidnight
		? i18n.t("Restaurant.detail.openingHours.nextDay", { time: span.closesAt })
		: span.closesAt;
	return `${span.opensAt}–${closesAt}`;
}

/**
 * 連続する曜日で同じ本文のものを 1 行へまとめる（`月–金 11:00–22:00`）。
 *
 * ⚠️ «今日» を使わない（タイムゾーンに依存しないこと）。並びは日曜始まり固定で、
 * `CALENDAR_WEEKDAY_KEYS` の順をそのまま畳む。飛び石（月と水だけ同じ）は
 * **まとめない** — 連続していないものを 1 行にすると読み手が誤解する。
 */
export function groupConsecutiveDays(
	textOf: (dayOfWeek: number) => string,
): { fromDay: number; toDay: number; text: string }[] {
	const groups: { fromDay: number; toDay: number; text: string }[] = [];
	for (let dayOfWeek = 0; dayOfWeek < CALENDAR_WEEKDAY_KEYS.length; dayOfWeek++) {
		const text = textOf(dayOfWeek);
		const last = groups[groups.length - 1];
		if (last && last.text === text && last.toDay === dayOfWeek - 1) {
			last.toDay = dayOfWeek;
		} else {
			groups.push({ fromDay: dayOfWeek, toDay: dayOfWeek, text });
		}
	}
	return groups;
}

/** 1 行の要約に並べる時刻。幅に収まらない言語では、時間帯の区切りだけで改行する */
const joinSpans = (spans: Hours["days"][number]["spans"]): string =>
	spans.map((span) => formatSpan(span).replace(/–/g, "\u2060–\u2060").replace(/ /g, "\u00a0")).join(" / ");

/** `月–金` / 単日ならそのまま */
const dayRange = ({ fromDay, toDay }: { fromDay: number; toDay: number }, labelOf: (dayOfWeek: number) => string) =>
	fromDay === toDay ? labelOf(fromDay) : `${labelOf(fromDay)}–${labelOf(toDay)}`;

/** 畳んだときの 1 行。`notice` は次の臨時休業（`12月31日 休業`） */
export function summaryOf(
	hours: Hours,
	groups: ReturnType<typeof groupConsecutiveDays>,
	{ timeZone, nowMs, format }: { timeZone: string | null; nowMs: number; format: BookingFormat },
	labelOf: (dayOfWeek: number) => string,
): { text: string; notice: string | null } {
	const t = (key: string, values?: Record<string, string>) => i18n.t(`Restaurant.detail.openingHours.${key}`, values);
	const exceptions = hours.exceptions ?? [];
	const closure = (skip?: string) => {
		const next = exceptions.find(({ date, spans }) => spans.length === 0 && date !== skip);
		return next ? `${format.monthDay(next.date)} ${t("exceptionClosed")}` : null;
	};
	const spansOn = (day: number) => hours.days.find(({ dayOfWeek }) => dayOfWeek === day)?.spans ?? [];
	if (timeZone) {
		const today = format.split(nowMs, timeZone).date;
		const special = exceptions.find(({ date }) => date === today);
		const spans = special?.spans ?? spansOn(weekdayOf(today));
		const text = spans.length > 0 ? joinSpans(spans) : t(special ? "exceptionClosed" : "closed");
		// 昼と夜に分かれる店では、臨時休業まで並べると 1 行に収まらない。開いた後に出す
		return { text: t("today", { text }), notice: spans.length > 1 ? null : closure(today) };
	}
	const open = groups.find(({ fromDay }) => spansOn(fromDay).length > 0);
	const notice = closure();
	if (!open) return { text: t("closed"), notice };
	const text = `${dayRange(open, labelOf)} ${joinSpans(spansOn(open.fromDay))}`;
	return { text: notice || groups.length === 1 ? text : t("more", { text }), notice };
}

export function RestaurantOpeningHours({ hours, timeZone = null, isNarrow = false, aside }: Props) {
	const [expanded, setExpanded] = useState(false);
	const styles = useThemedStyles(createStyles);
	const { colors } = useAppTheme();

	/*
	データが無い店では、営業時間の側を何も出さない（上の設計コメント）。

	⚠️ `days` が **配列であること自体を確かめる**。`hours.days.length` だけを見ていたら、
	   想定外の応答（この API を持たない古い API の 404 本文など）で
	   `Cannot read properties of undefined` になり、**店舗詳細ごと落ちた**（実測）。
	   営業時間は «あれば出す» 情報で、これが原因で店の画面が開けないのは割に合わない。

	⚠️ **判定は早期 return より前に置くが、フックはさらにその前に置く。**
	   `useMemo` を early return の後ろへ書いて lint に落とされた（2026-09-24）。
	   `hours` が null → 値ありへ変わるとフックの呼び出し順が変わり、React が壊れる。
	*/
	const hasHours = Boolean(hours && Array.isArray(hours.days) && hours.days.length > 0);

	const textOf = (dayOfWeek: number) => {
		const spans = hours?.days?.find((d) => d.dayOfWeek === dayOfWeek)?.spans ?? [];
		return spans.length === 0 ? i18n.t("Restaurant.detail.openingHours.closed") : spans.map(formatSpan).join("  ");
	};
	const labelOf = (dayOfWeek: number) => i18n.t(`MyDishes.calendar.weekdays.${CALENDAR_WEEKDAY_KEYS[dayOfWeek]}`);
	// eslint-disable-next-line react-hooks/exhaustive-deps
	const groups = useMemo(() => (hasHours ? groupConsecutiveDays(textOf) : []), [hours, hasHours]);

	if (!hasHours || !hours) return aside ? <View style={styles.titleRow}>{aside}</View> : null;
	const format = bookingFormat(i18n.locale);
	// 古い API は返さない
	const exceptions = hours.exceptions ?? [];
	const summary = summaryOf(hours, groups, { timeZone, nowMs: Date.now(), format }, labelOf);
	const Chevron = expanded ? ChevronUp : ChevronDown;

	return (
		<View testID="restaurant-opening-hours">
			<View style={styles.titleRow}>
				<Pressable
					style={styles.toggle}
					onPress={() => setExpanded((v) => !v)}
					accessibilityRole="button"
					accessibilityState={{ expanded }}
					accessibilityLabel={[
						i18n.t("Restaurant.detail.openingHours.title"),
						summary.text,
						summary.notice,
						i18n.t(expanded ? "Restaurant.detail.openingHours.hideAll" : "Restaurant.detail.openingHours.showAll"),
					]
						.filter(Boolean)
						.join(" ")}
					testID="restaurant-opening-hours-toggle">
					<Clock size={16} color={colors.textSecondary} style={styles.icon} />
					<View style={styles.summary}>
						<Text
							{...localeTextProps(i18n.locale, [styles.summaryText, isNarrow && styles.narrow])}
							testID="restaurant-opening-hours-summary">
							{summary.text}
						</Text>
						{summary.notice ? <Text style={styles.notice}>{summary.notice}</Text> : null}
					</View>
					<Chevron size={16} color={colors.textSecondary} style={styles.icon} />
				</Pressable>
				{aside}
			</View>

			{expanded ? (
				<View style={styles.detail}>
					{CALENDAR_WEEKDAY_KEYS.map((key, dayOfWeek) => (
						<View key={key} style={styles.dayRow} testID={`restaurant-opening-hours-day-${dayOfWeek}`}>
							<Text style={styles.dayLabel}>{labelOf(dayOfWeek)}</Text>
							<Text {...localeTextProps(i18n.locale, styles.daySpans)}>{textOf(dayOfWeek)}</Text>
						</View>
					))}

					{/* #2194 店が登録した臨時休業・特別営業。店の現地の日付のまま出す（«本日» とは書かない） */}
					{exceptions.length > 0 ? (
						<View style={styles.exceptions} testID="restaurant-opening-hours-exceptions">
							<Text {...localeTextProps(i18n.locale, styles.exceptionsTitle)}>
								{i18n.t("Restaurant.detail.openingHours.exceptions")}
							</Text>
							{exceptions.map(({ date, spans }) => (
								<View key={date} style={styles.dayRow}>
									<Text style={styles.exceptionLabel}>{format.date(date)}</Text>
									<Text {...localeTextProps(i18n.locale, styles.daySpans)}>
										{spans.length === 0
											? i18n.t("Restaurant.detail.openingHours.exceptionClosed")
											: spans.map(formatSpan).join("  ")}
									</Text>
								</View>
							))}
						</View>
					) : null}

					{/* #1666 完了条件「**出所・鮮度を含めて**保持 / 表示できる」。
					    出所は曜日ごとに違いうるので、実際に採られたものを全部並べる（片方を偽らない） */}
					<Text style={styles.provenance} testID="restaurant-opening-hours-provenance">
						{i18n.t("Restaurant.detail.openingHours.provenance", {
							sources: hours.sources
								.map((source) =>
									i18n.t(`Restaurant.detail.openingHours.sources.${source}`, {
										defaultValue: source,
									}),
								)
								.join(" / "),
							date: hours.fetchedAt ? hours.fetchedAt.slice(0, 10) : "",
						})}
					</Text>
				</View>
			) : null}
		</View>
	);
}

/**
 * OpenStreetMap の権利者の表示。営業時間の出典が OpenStreetMap を含む店だけに出す。
 *
 * #2404 【設計】営業時間を畳んでいる間も時刻は見えているので、開いた中ではなく、画面の下端に常に置く。
 */
export function OsmCopyright({ hours }: { hours: Hours | null }) {
	const styles = useThemedStyles(createStyles);
	if (!hours?.sources?.includes("osm")) return null;
	return (
		<Text
			style={styles.copyright}
			onPress={() => openExternalUrl(OSM_COPYRIGHT_URL)}
			accessibilityRole="link"
			testID="restaurant-opening-hours-osm-copyright">
			{OSM_COPYRIGHT_NOTICE}
		</Text>
	);
}

const createStyles = (colors: Palette) =>
	StyleSheet.create({
		// 押せる高さを 44 未満にしない
		titleRow: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 44 },
		toggle: { flexShrink: 1, flexDirection: "row", alignItems: "center", gap: 6, minHeight: 44 },
		icon: { flexShrink: 0 },
		summary: { flexShrink: 1, flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 8 },
		summaryText: { fontSize: 13, lineHeight: 18, color: colors.textStrong },
		narrow: { fontSize: 12 },
		notice: { fontSize: 12, lineHeight: 18, color: colors.textSecondary },
		detail: { paddingBottom: 12 },
		dayRow: { flexDirection: "row", alignItems: "flex-start", gap: 8, paddingVertical: 2 },
		// 曜日の列幅を固定して時刻の左端を揃える（揃っていないと表として読めない）
		dayLabel: { width: 56, fontSize: 13, lineHeight: 20, color: colors.textSecondary },
		daySpans: { flex: 1, fontSize: 13, lineHeight: 20, color: colors.textStrong },
		exceptions: { marginTop: 8 },
		exceptionsTitle: { fontSize: 13, lineHeight: 20, fontWeight: "700", color: colors.textStrong },
		// 日付と曜日（`12月31日(木)`）が 1 行に収まる幅
		exceptionLabel: { width: 104, fontSize: 13, lineHeight: 20, color: colors.textSecondary },
		// §2 補足は 12–13 / 400、色は副文字色
		provenance: { marginTop: 8, fontSize: 12, color: colors.textSecondary },
		copyright: {
			paddingVertical: 8,
			fontSize: 12,
			textAlign: "center",
			color: colors.textSecondary,
			textDecorationLine: "underline",
		},
	});
