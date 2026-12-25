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

## 店舗側の機能を使っている店舗では、見出しの 1 行だけにする（`isCompact`）

#2235 この店舗のカードには特典・店舗情報の行も並ぶ。曜日別の行まで表示すると、料理の投稿が最初の画面に
入らない。見出しの右に要約を 1 つ置き、曜日別・臨時の営業・出典は開いた後に表示する。
予約の受付から店舗のタイムゾーンが分かる場合（`timeZone`）に限り、要約は店舗の現地の «本日» にする。
*/

import React, { useMemo, useState } from "react";
import { View, Text, StyleSheet, Pressable } from "react-native";
import { ChevronDown, ChevronUp, Clock } from "lucide-react-native";
import i18n from "@/lib/i18n";
import { openExternalUrl } from "@/lib/openExternalUrl";
import { isRtlLocale } from "@/lib/rtlLocales";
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
	hours: GetRestaurantOpeningHoursResponse | null;
	/** 見出しの 1 行に要約し、ほかは開いた後に表示する */
	isCompact?: boolean;
	/** 店舗のタイムゾーン。分かる場合だけ渡す */
	timeZone?: string | null;
};

/** OpenStreetMap のデータを出す画面には、権利者の表示とこのリンクが要る（ODbL） */
const OSM_COPYRIGHT_URL = "https://www.openstreetmap.org/copyright";
/** 畳んだときに出す «臨時の営業・休業» の日数 */
const SHOWN_EXCEPTIONS = 3;
// 途中で改行しない空白（\u00a0）でつなぐ
const OSM_COPYRIGHT_NOTICE = "©\u00a0OpenStreetMap\u00a0contributors";

/** `18:00–02:00` のような日またぎは、閉店側に «翌» を付ける（付けないと 8 時間営業に見える） */
function formatSpan(span: { opensAt: string; closesAt: string; crossesMidnight: boolean }): string {
	const closesAt = span.crossesMidnight
		? // 「(next day)」のように長い言語では、括弧の前だけで改行する
			i18n
				.t("Restaurant.detail.openingHours.nextDay", { time: span.closesAt })
				.replace(/\(.*\)/, (note) => note.replace(/ /g, "\u00a0"))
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

type Spans = GetRestaurantOpeningHoursResponse["days"][number]["spans"];
type Hours = GetRestaurantOpeningHoursResponse;

/** 閉じているときに見出しの右へ置く要約。`notice` は次の臨時休業（`12/31 休業`） */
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
	if (timeZone) {
		const today = format.split(nowMs, timeZone).date;
		const special = exceptions.find(({ date }) => date === today);
		const spans: Spans = special?.spans ?? hours.days.find((day) => day.dayOfWeek === weekdayOf(today))?.spans ?? [];
		const text = spans.length > 0 ? spans.map(formatSpan).join(" / ") : t(special ? "exceptionClosed" : "closed");
		// 昼と夜に分かれる店舗では、臨時休業まで並べると幅に収まらない。開いた後に表示する
		return { text: t("today", { text }), notice: spans.length > 1 ? null : closure(today) };
	}
	const open = groups.find(
		({ fromDay }) => (hours.days.find((day) => day.dayOfWeek === fromDay)?.spans.length ?? 0) > 0,
	);
	const notice = closure();
	if (!open) return { text: t("closed"), notice };
	const text = `${dayRange(open, labelOf)} ${open.text}`;
	return { text: notice || groups.length === 1 ? text : t("more", { text }), notice };
}

/** `月–金` / 単日ならそのまま */
const dayRange = ({ fromDay, toDay }: { fromDay: number; toDay: number }, labelOf: (dayOfWeek: number) => string) =>
	fromDay === toDay ? labelOf(fromDay) : `${labelOf(fromDay)}–${labelOf(toDay)}`;

export function RestaurantOpeningHours({ hours, isCompact = false, timeZone = null }: Props) {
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

	const isFolded = isCompact && !expanded;
	const summary = isFolded ? summaryOf(hours, groups, { timeZone, nowMs: Date.now(), format }, labelOf) : null;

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
				label: dayRange(g, labelOf),
				text: g.text,
			}));

	return (
		<View style={!isCompact && styles.container} testID="restaurant-opening-hours">
			{/* 見出しそのものを開閉のトグルにする（押せるものは押せる見た目にする = §3） */}
			<Pressable
				style={[styles.titleRow, isCompact && styles.titleRowCompact]}
				onPress={() => setExpanded((v) => !v)}
				accessibilityRole="button"
				accessibilityState={{ expanded }}
				accessibilityLabel={[
					summary && i18n.t("Restaurant.detail.openingHours.title"),
					summary?.text,
					summary?.notice,
					i18n.t(expanded ? "Restaurant.detail.openingHours.hideAll" : "Restaurant.detail.openingHours.showAll"),
				]
					.filter(Boolean)
					.join(" ")}
				testID="restaurant-opening-hours-toggle">
				<Clock size={16} color={colors.textSecondary} />
				<Text style={[styles.title, isCompact && styles.titleCompact]}>
					{i18n.t("Restaurant.detail.openingHours.title")}
				</Text>
				{summary ? (
					<View style={styles.summary}>
						<Text
							style={[styles.summaryText, { textAlign: isRtlLocale(i18n.locale) ? "left" : "right" }]}
							numberOfLines={2}
							testID="restaurant-opening-hours-summary">
							{summary.text}
						</Text>
						{summary.notice ? <Text style={styles.toggleText}>{summary.notice}</Text> : null}
					</View>
				) : (
					<>
						<View style={styles.titleSpacer} />
						<Text style={styles.toggleText}>
							{i18n.t(expanded ? "Restaurant.detail.openingHours.hideAll" : "Restaurant.detail.openingHours.showAll")}
						</Text>
					</>
				)}
				{expanded ? (
					<ChevronUp size={16} color={colors.textSecondary} />
				) : (
					<ChevronDown size={16} color={colors.textSecondary} />
				)}
			</Pressable>

			{isFolded ? null : (
				<>
					{rows.map((row) => (
						<View key={row.key} style={styles.dayRow} testID={`restaurant-opening-hours-day-${row.dayOfWeek}`}>
							<Text style={[styles.dayLabel, !/^(ja|zh|ko)/.test(i18n.locale) && styles.dayLabelWide]}>
								{row.label}
							</Text>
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
						{/* 権利者の表示は出典の続きに書く。行を分けると、その分だけ料理の投稿が下がる */}
						{hours.sources.includes("osm") ? (
							<>
								{"  "}
								<Text
									style={styles.copyright}
									onPress={() => openExternalUrl(OSM_COPYRIGHT_URL)}
									accessibilityRole="link"
									testID="restaurant-opening-hours-osm-copyright">
									{OSM_COPYRIGHT_NOTICE}
								</Text>
							</>
						) : null}
					</Text>
				</>
			)}
		</View>
	);
}

const createStyles = (colors: Palette) =>
	StyleSheet.create({
		container: { marginTop: 14 },
		// 見出し行がトグル。押せる高さを確保する（44 未満にしない）
		titleRow: { flexDirection: "row", alignItems: "center", gap: 6, minHeight: 44 },
		// カードのほかの行（特典・店舗情報）と同じ高さ
		titleRowCompact: { minHeight: 40 },
		titleSpacer: { flex: 1 },
		// 臨時休業は、本日の時刻と同じ行に収まらないときだけ次の行へ送る
		summary: {
			flex: 1,
			flexDirection: "row",
			flexWrap: "wrap",
			alignItems: "center",
			justifyContent: "flex-end",
			columnGap: 8,
		},
		summaryText: { flexShrink: 1, fontSize: 13, color: colors.textStrong },
		// §1 ナビゲーション相当なので赤を使わない。§2 補足は 12–13 / 400
		toggleText: { fontSize: 12, color: colors.textSecondary },
		// §2 セクション見出しは 14–15 / 700
		title: { fontSize: 14, fontWeight: "700", color: colors.textStrong },
		// 特典の内容（太字）より目立たせない
		titleCompact: { fontWeight: "500", color: colors.textSecondaryStrong },
		dayRow: { flexDirection: "row", alignItems: "flex-start", paddingVertical: 2 },
		// 曜日の列幅を固定して時刻の左端を揃える（揃っていないと表として読めない）
		// 畳んだときは 2 日分（`月–金`）が入るので幅を広げる（28 だと折り返す）
		dayLabel: { width: 56, fontSize: 13, color: colors.textSecondary },
		// 漢字・ハングル以外の曜日（`Mon–Thu` など）は長く、56 では折り返す
		dayLabelWide: { width: 92 },
		daySpans: { flex: 1, fontSize: 13, color: colors.textStrong },
		exceptions: { marginTop: 8 },
		exceptionsTitle: { fontSize: 13, fontWeight: "700", color: colors.textStrong, marginBottom: 2 },
		// 日付と曜日（`12月31日(木)`）が 1 行に収まる幅
		exceptionLabel: { width: 104, fontSize: 13, color: colors.textSecondary },
		// §2 補足は 12–13 / 400、色は副文字色
		provenance: { marginTop: 8, fontSize: 12, color: colors.textSecondary },
		copyright: { textDecorationLine: "underline" },
	});
