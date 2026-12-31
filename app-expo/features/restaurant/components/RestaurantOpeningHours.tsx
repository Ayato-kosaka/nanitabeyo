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

⚠️ **«本日の営業時間» にはしない。** «今日» を出すには店のタイムゾーンが要り、
判定は JST 固定である（上の注記）。韓国の店で «本日 11:00–22:00» と書けば嘘になる。
曜日のまとめ方は時差に依存しないので、要約なら安全に畳める。

⚠️ 開閉は **ナビゲーション扱い**なので赤を使わない（`docs/design-guidelines.md` §1）。
*/

import React, { useMemo, useState } from "react";
import { View, Text, StyleSheet, Pressable } from "react-native";
import { ChevronDown, ChevronUp } from "lucide-react-native";
import i18n from "@/lib/i18n";
import { openExternalUrl } from "@/lib/openExternalUrl";
import { useThemedStyles, useAppTheme } from "@/contexts/ThemeProvider";
import { type Palette } from "@/constants/Palette";
import { bookingFormat } from "@/features/booking/lib/format";
import { localeTextProps } from "@/features/restaurant/lib/writingDirection";
// ⚠️ 曜日の並び・ラベルはカレンダーと同じものを使う（週の始まりは日曜固定 = §4-1）。
//    ここへ ["月","火",…] を書き写すと、カレンダーと店舗詳細で週の始まりがずれる。
import { CALENDAR_WEEKDAY_KEYS } from "@/features/myDishes/calendar";
import type { GetRestaurantOpeningHoursResponse } from "@shared/api/v1/res";

/*
⚠️ **このコンポーネントは自分で取りに行かない。** 取得は
`features/restaurant/hooks/useRestaurantOpeningHours.ts` が持ち、画面が渡す。
理由はそのファイルの冒頭に書いてある（import グラフに `lib/supabase` が入り、
この画面を描く既存テストが suite ごと落ちた）。
*/
type Props = { hours: GetRestaurantOpeningHoursResponse | null };

/** OpenStreetMap のデータを出す画面には、権利者の表示とこのリンクが要る（ODbL） */
const OSM_COPYRIGHT_URL = "https://www.openstreetmap.org/copyright";
/** 畳んだときに出す «臨時の営業・休業» の日数 */
const SHOWN_EXCEPTIONS = 3;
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

export function RestaurantOpeningHours({ hours }: Props) {
	const [expanded, setExpanded] = useState(false);
	const styles = useThemedStyles(createStyles);
	const { colors } = useAppTheme();

	/*
	データが無い店では欄ごと出さない（上の設計コメント）。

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

	if (!hasHours || !hours) return null;
	// 古い API は返さない。多すぎる日は畳んだときに先頭だけを出す
	const format = bookingFormat(i18n.locale);
	const exceptions = (hours.exceptions ?? []).slice(0, expanded ? undefined : SHOWN_EXCEPTIONS);

	const rows = expanded
		? CALENDAR_WEEKDAY_KEYS.map((_key, dayOfWeek) => ({
				key: `d${dayOfWeek}`,
				dayOfWeek,
				label: labelOf(dayOfWeek),
				text: textOf(dayOfWeek),
			}))
		: groups.map((g) => ({
				key: `g${g.fromDay}`,
				dayOfWeek: g.fromDay,
				// `月–金` / 単日ならそのまま
				label: g.fromDay === g.toDay ? labelOf(g.fromDay) : `${labelOf(g.fromDay)}–${labelOf(g.toDay)}`,
				text: g.text,
			}));

	return (
		<View style={styles.container} testID="restaurant-opening-hours">
			{/* 見出しそのものを開閉のトグルにする（押せるものは押せる見た目にする = §3） */}
			<Pressable
				style={styles.titleRow}
				onPress={() => setExpanded((v) => !v)}
				accessibilityRole="button"
				accessibilityState={{ expanded }}
				accessibilityLabel={i18n.t(
					expanded ? "Restaurant.detail.openingHours.hideAll" : "Restaurant.detail.openingHours.showAll",
				)}
				testID="restaurant-opening-hours-toggle">
				<Text style={styles.title}>{i18n.t("Restaurant.detail.openingHours.title")}</Text>
				<View style={styles.titleSpacer} />
				<Text style={styles.toggleText}>
					{i18n.t(expanded ? "Restaurant.detail.openingHours.hideAll" : "Restaurant.detail.openingHours.showAll")}
				</Text>
				{expanded ? (
					<ChevronUp size={16} color={colors.textSecondary} />
				) : (
					<ChevronDown size={16} color={colors.textSecondary} />
				)}
			</Pressable>

			{rows.map((row) => (
				<View key={row.key} style={styles.dayRow} testID={`restaurant-opening-hours-day-${row.dayOfWeek}`}>
					<Text style={styles.dayLabel}>{row.label}</Text>
					<Text {...localeTextProps(i18n.locale, styles.daySpans)}>{row.text}</Text>
				</View>
			))}

			{/* #2194 店舗が登録した臨時休業・特別営業。店舗の現地の日付のまま出す（«本日» とは書かない） */}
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
			{hours.sources.includes("osm") ? (
				<Text
					style={styles.copyright}
					onPress={() => openExternalUrl(OSM_COPYRIGHT_URL)}
					accessibilityRole="link"
					testID="restaurant-opening-hours-osm-copyright">
					{OSM_COPYRIGHT_NOTICE}
				</Text>
			) : null}
		</View>
	);
}

const createStyles = (colors: Palette) =>
	StyleSheet.create({
		// 区画の形（罫線・余白）は RestaurantSection と同じ。見出し行が開閉を兼ねるので部品は分けてある
		container: {
			marginHorizontal: 16,
			paddingTop: 4,
			paddingBottom: 16,
			borderTopWidth: 1,
			borderTopColor: colors.borderMuted,
		},
		// 見出し行がトグル。押せる高さを確保する（44 未満にしない）
		titleRow: { flexDirection: "row", alignItems: "center", gap: 6, minHeight: 44 },
		titleSpacer: { flex: 1 },
		// §1 ナビゲーション相当なので赤を使わない。§2 補足は 12–13 / 400
		toggleText: { fontSize: 12, color: colors.textSecondary },
		// §2 セクション見出しは 14–15 / 700
		title: { fontSize: 15, fontWeight: "700", color: colors.textPrimaryAlt },
		dayRow: { flexDirection: "row", alignItems: "flex-start", gap: 8, paddingVertical: 2 },
		// 曜日の列幅を固定して時刻の左端を揃える（揃っていないと表として読めない）
		// 畳んだときは 2 日ぶん（`Tue–Thu`）が入る。いちばん長いアラビア語が 1 行に収まる幅にする
		dayLabel: { width: 68, fontSize: 13, lineHeight: 20, color: colors.textSecondary },
		daySpans: { flex: 1, fontSize: 13, lineHeight: 20, color: colors.textStrong },
		exceptions: { marginTop: 8 },
		exceptionsTitle: { fontSize: 13, lineHeight: 20, fontWeight: "700", color: colors.textStrong },
		// 日付と曜日（`12月31日(木)`）が 1 行に収まる幅
		exceptionLabel: { width: 104, fontSize: 13, lineHeight: 20, color: colors.textSecondary },
		// §2 補足は 12–13 / 400、色は副文字色
		provenance: { marginTop: 8, fontSize: 12, color: colors.textSecondary },
		copyright: {
			alignSelf: "flex-start",
			paddingVertical: 4,
			fontSize: 12,
			color: colors.textSecondary,
			textDecorationLine: "underline",
		},
	});
