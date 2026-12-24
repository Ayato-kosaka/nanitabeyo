/**
 * #288 / #1666 `restaurant_opening_hours` / `restaurant_hours_exceptions` から
 * 「**選んだ時間帯**に、この店は営業しているか」を **3値**（open / closed / unknown）で
 * 求める判定ロジックの正本。
 *
 * ⚠️ #288 の差し戻し: 当初（PR #1806）は «いま営業中か»（`new Date()` の瞬間）で
 * 判定していたが、これだと夜22時に「朝食」で検索すると22時時点で絞られ、朝食営業の店が
 * 消えてしまう。#288 が求めているのは «選んだ timeSlot の窓と営業時間が重なるか» であって
 * «いま» ではない。そのため判定の入力は「今の時刻」ではなく
 * `shared/utils/timeSlot.ts` の {@link TimeSlotWindow}（例: dinner なら 15:00-22:00）にした。
 *
 * 3値にする理由（#1666 コメント参照、オーナー承認済み）:
 *   - `closed`（営業時間が分かっていて、選んだ時間帯には閉まっている） → 検索結果から除外してよい
 *   - `unknown`（営業時間が分からない）                                 → 無条件で候補に残す（今と同じ）
 *   - `open`（分かっていて、選んだ時間帯の一部でも開いている）          → 現状の重みどおり微加点
 * `EXISTS(...)` のような2値にすると「データが無い店」と「閉まっている店」が同じ値になり、
 * coverage が低い（当面ごく一部）状況ではほぼ無風になる。
 *
 * ここは **DB にも Date にも触れない純関数** にしてある。呼び出し側（API の
 * `restaurant-opening-status.ts`）が Prisma から生データを取ってここへ渡すだけの薄い層になり、
 * 判定ロジック本体はここ1箇所だけを unit test で固定できる
 * （`shared/utils/priceBand.ts` と同じ構え。本番のロジックをテストへ写経しない）。
 */

import type { TimeSlotWindow } from "./timeSlot";

/** 出所（source）。曜日ごとに OSM と公式サイトが食い違うのが普通なので、優先順位で解決する */
export type RestaurantHoursSource = "osm" | "official_site" | "user" | "owner";

/**
 * #1666 / #2194 【設計】出所の優先順位。配列の先頭ほど優先。
 *
 * **店が自分で入れた値（`owner`）が一番強い。** 店向けの画面で直した営業時間が、
 * 公式サイトの巡回結果や OSM に負けて表示されないことがあってはならない。
 * `owner` だけは «曜日ごと» ではなく «週まるごと» 採る（{@link effectiveHoursRows}）。
 *
 * 未知の source（想定外データ）が来た場合はどれとも一致しないため、
 * {@link resolveOpeningStatus} 側で決定的なフォールバック（source の辞書順）を用いる。
 */
export const RESTAURANT_HOURS_SOURCE_PRIORITY: readonly RestaurantHoursSource[] = [
	"owner",
	"official_site",
	"osm",
	"user",
];

/** `restaurant_opening_hours` の1行。分・曜日は呼び出し側（DB層）が変換して渡す */
export type RestaurantOpeningHourRow = {
	source: string;
	/** 0 = 日曜 … 6 = 土曜（PostgreSQL の EXTRACT(DOW) と同じ並び） */
	dayOfWeek: number;
	/** 0-1439（真夜中からの分） */
	opensAtMinutes: number;
	/** 0-1439（真夜中からの分） */
	closesAtMinutes: number;
	/** `closesAtMinutes <= opensAtMinutes`（18:00–02:00 のような深夜営業）のとき true */
	crossesMidnight: boolean;
};

/** `restaurant_hours_exceptions` の1行。休業なら opens/closes は null */
export type RestaurantHoursExceptionRow = {
	source: string;
	/** YYYY-MM-DD */
	exceptionDate: string;
	isClosed: boolean;
	opensAtMinutes: number | null;
	closesAtMinutes: number | null;
};

export type RestaurantOpeningStatus = "open" | "closed" | "unknown";

/** {@link resolveOpeningStatus} が必要とする「検索している日」の文脈。日をまたぐ判定のため前日ぶんも持つ */
export type OpeningStatusCalendarContext = {
	/** YYYY-MM-DD（判定対象の暦日 = 検索している日） */
	todayDate: string;
	todayDayOfWeek: number;
	/** YYYY-MM-DD（前日。深夜営業の食い込みを拾うために使う） */
	yesterdayDate: string;
	yesterdayDayOfWeek: number;
	/** 判定したい時間帯の窓（`todayDate` を基準にした [start, end) 分）。late_night のように日をまたぐ窓もありうる */
	window: TimeSlotWindow;
};

/**
 * UTC の `now` と判定したい {@link TimeSlotWindow} から JST 基準の
 * {@link OpeningStatusCalendarContext} を作る。
 *
 * ⚠️ **日本国内前提で JST 固定にしている。** `opens_at`/`closes_at` は TIME
 * （タイムゾーン無し）で店の現地時刻だが、店ごとのタイムゾーンを解決する仕組みが
 * まだ無い（`restaurants.country_code` はあるが、国 → タイムゾーンの変換は未実装）。
 * 海外店舗を扱うようになったら、ここを `country_code` 等から解決する形へ拡張すること。
 *
 * `Date` の `getUTCHours()` 系だけを使い、`getHours()`（ホストのローカル TZ 依存）は
 * 使わない。実行環境（CI / Cloud Run 等）のローカル TZ が UTC とは限らないため。
 *
 * `now` は「検索している日（何曜日か）」を決めるためだけに使う。窓自体（何時〜何時か）は
 * `window` 引数がそのまま持つ — #288 の差し戻し前は `now` の時刻そのもので判定しており、
 * それが「夜に朝食を検索すると絞られる」原因だった。
 */
export function deriveJstCalendarContext(nowUtc: Date, window: TimeSlotWindow): OpeningStatusCalendarContext {
	const JST_OFFSET_MS = 9 * 60 * 60 * 1000;
	const DAY_MS = 24 * 60 * 60 * 1000;

	const jst = new Date(nowUtc.getTime() + JST_OFFSET_MS);
	const yesterday = new Date(jst.getTime() - DAY_MS);

	return {
		todayDate: jst.toISOString().slice(0, 10),
		todayDayOfWeek: jst.getUTCDay(),
		yesterdayDate: yesterday.toISOString().slice(0, 10),
		yesterdayDayOfWeek: yesterday.getUTCDay(),
		window,
	};
}

/**
 * 複数 source が同じ日/同じ日付を主張するとき、優先順位に従って1つだけ選ぶ。
 *
 * ⚠️ **export しているのは «表示» 側（GET /v1/restaurants/:id/opening-hours）にも
 *    同じ規則が要るからである。** 週の一覧を組み立てるときに «どの出所を採るか» を
 *    向こうへ書き写すと、判定（この下の resolveOpeningStatus）と表示が食い違い、
 *    «一覧には公式サイトの時間が出ているのに、絞り込みは OSM で動く» という状態になる。
 */
export function pickPrioritySource(sources: readonly string[]): string | null {
	if (sources.length === 0) return null;
	for (const candidate of RESTAURANT_HOURS_SOURCE_PRIORITY) {
		if (sources.includes(candidate)) return candidate;
	}
	// 優先順位表に無い source が来ても落ちないよう、決定的に（辞書順で）1つ選ぶ
	return [...sources].sort()[0];
}

/**
 * #2194 【設計】**店が営業時間を入れた店では、店の行だけを残す（ほかの出所は週まるごと捨てる）。**
 *
 * 店向けの画面は 1 週間ぶんをまとめて編集するので、店の行が無い曜日は «定休» と
 * 店が言っている。曜日ごとの解決のままだと、**店が日曜を休みにした瞬間に OSM の日曜が
 * よみがえり**、休みの日に «営業» と案内してしまう。
 *
 * 公式サイトや OSM は «書いてある曜日だけ» の断片なので、曜日ごとの解決のままでよい
 * （月〜金しか書いていない公式サイトの土日を OSM が補う。{@link buildWeeklyOpeningHours}）。
 */
function effectiveHoursRows(rows: readonly RestaurantOpeningHourRow[]): readonly RestaurantOpeningHourRow[] {
	const ownerRows = rows.filter((r) => r.source === "owner");
	return ownerRows.length > 0 ? ownerRows : rows;
}

type ResolvedWindow = {
	opensAtMinutes: number;
	closesAtMinutes: number;
	crossesMidnight: boolean;
};

/**
 * ある1つの暦日について「有効な営業コマ」を確定させる。
 *
 * - その日付の例外（`restaurant_hours_exceptions`）があれば、通常営業を**丸ごと上書き**する
 *   （休業なら空配列、時間指定ありならその日のコマだけを返す）
 * - 例外が無ければ、その曜日の通常営業（`restaurant_opening_hours`）を返す
 * - source の優先順位解決は **この日の全コマ**（例外・通常営業それぞれ）に対して行う。
 *   「深夜営業ぶんだけ」のように先にコマの種類で絞ってから優先順位を決めると、
 *   優先 source がその日その種類のコマを持たないだけで劣後 source が誤って採用されうる
 *   （例: official_site がランチのみでディナー無し／osm がランチ・ディナー両方の場合、
 *   official_site の「ディナー無し」を正として扱う必要がある）
 */
function resolveEffectiveWindows(
	hoursForDay: readonly RestaurantOpeningHourRow[],
	exceptionsForDate: readonly RestaurantHoursExceptionRow[],
): ResolvedWindow[] {
	const exceptionSource = pickPrioritySource(exceptionsForDate.map((e) => e.source));
	if (exceptionSource !== null) {
		// #2194 例外は 1 日に複数コマありうる（昼と夜がある店の «大みそかは短縮»）。先頭の 1 件だけ見ない
		const adopted = exceptionsForDate.filter((e) => e.source === exceptionSource);
		if (adopted.some((e) => e.isClosed)) return [];
		return adopted.map((exception) => {
			// #1666 migration の CHECK 制約により、is_closed=false なら opens/closes は必ず両方非 null
			const opensAtMinutes = exception.opensAtMinutes!;
			const closesAtMinutes = exception.closesAtMinutes!;
			return {
				opensAtMinutes,
				closesAtMinutes,
				crossesMidnight: closesAtMinutes <= opensAtMinutes,
			};
		});
	}

	const hoursSource = pickPrioritySource(hoursForDay.map((h) => h.source));
	if (hoursSource === null) return [];
	return hoursForDay
		.filter((h) => h.source === hoursSource)
		.map((h) => ({
			opensAtMinutes: h.opensAtMinutes,
			closesAtMinutes: h.closesAtMinutes,
			crossesMidnight: h.crossesMidnight,
		}));
}

/** 1日 = 1440分。todayDate を基準にした絶対分のタイムラインで日またぎを扱うためのオフセット */
const DAY_MINUTES = 24 * 60;

/**
 * `resolveEffectiveWindows` が返す1コマを、`dayOffset`（0=昨日, 1=今日）を基準にした
 * 絶対分の [start, end) へ変換する。`crossesMidnight` なコマは翌日（dayOffset+1）へ食い込む。
 */
function toAbsoluteMinutes(window: ResolvedWindow, dayOffset: number): { start: number; end: number } {
	const start = dayOffset * DAY_MINUTES + window.opensAtMinutes;
	const end = window.crossesMidnight
		? (dayOffset + 1) * DAY_MINUTES + window.closesAtMinutes
		: dayOffset * DAY_MINUTES + window.closesAtMinutes;
	return { start, end };
}

/**
 * `hours` / `exceptions`（対象レストラン1店ぶん）と、判定したい時間帯の文脈から3値の営業状態を返す。
 *
 * 「重なる」の定義: 判定したい窓（{@link OpeningStatusCalendarContext.window}）と、
 * その日の営業コマが **1分でも重なれば** `open`。窓・営業コマのどちらも日をまたぎうるため、
 * `todayDate` を dayOffset=1（0..1439分）、前日を dayOffset=0、日またぎ分の翌日側を
 * dayOffset=2 とした絶対分のタイムラインへ両方を揃えてから区間の重なりを見る。
 *
 * 深夜営業（`18:00–02:00` のような `crossesMidnight` なコマ）は、前日の営業が
 * 「今日の 0:00–closesAt」へ食い込んでいるものとして扱う。ここを落とすと、
 * 深夜営業の店を late_night の窓で引いたときに誤って `closed`（または `unknown`）と
 * 判定してしまう。
 */
export function resolveOpeningStatus(params: {
	hours: readonly RestaurantOpeningHourRow[];
	exceptions: readonly RestaurantHoursExceptionRow[];
	context: OpeningStatusCalendarContext;
}): RestaurantOpeningStatus {
	const { exceptions, context } = params;
	const hours = effectiveHoursRows(params.hours);
	const { todayDate, todayDayOfWeek, yesterdayDate, yesterdayDayOfWeek, window } = context;

	// 窓を「今日」(dayOffset=1) 基準の絶対分へ。日をまたぐ窓（late_night）は翌日側(dayOffset=2)へ伸びる
	const windowStart = DAY_MINUTES + window.startMinutes;
	const windowEnd =
		window.startMinutes < window.endMinutesExclusive
			? DAY_MINUTES + window.endMinutesExclusive
			: 2 * DAY_MINUTES + window.endMinutesExclusive;

	// 今日始まるコマ（深夜営業なら今日ぶんは opensAt〜翌日の closesAt まで）
	const todayHours = hours.filter((h) => h.dayOfWeek === todayDayOfWeek);
	const todayExceptions = exceptions.filter((e) => e.exceptionDate === todayDate);
	const todayWindows = resolveEffectiveWindows(todayHours, todayExceptions);

	// 前日始まりで日をまたいで今日へ食い込むコマ（前日の opensAt〜今日の closesAt まで）
	const yesterdayHours = hours.filter((h) => h.dayOfWeek === yesterdayDayOfWeek);
	const yesterdayExceptions = exceptions.filter((e) => e.exceptionDate === yesterdayDate);
	const yesterdayWindows = resolveEffectiveWindows(yesterdayHours, yesterdayExceptions);

	const overlapsWindow = (w: ResolvedWindow, dayOffset: number): boolean => {
		const { start, end } = toAbsoluteMinutes(w, dayOffset);
		return Math.max(start, windowStart) < Math.min(end, windowEnd);
	};

	const isOpen = todayWindows.some((w) => overlapsWindow(w, 1)) || yesterdayWindows.some((w) => overlapsWindow(w, 0));

	if (isOpen) return "open";

	// 「分かっていて閉まっている」と言うには、この店の営業時間データ自体が
	// （どの曜日であれ）1件でも存在すること。1件も無ければ判定不能＝unknown
	const hasKnownData =
		hours.length > 0 || exceptions.some((e) => e.exceptionDate === todayDate || e.exceptionDate === yesterdayDate);

	return hasKnownData ? "closed" : "unknown";
}

/* ==========================================================================
 * 表示（GET /v1/restaurants/:id/opening-hours）
 * ========================================================================== */

/** 週の 1 日ぶん。`spans` が空なら **その曜日は定休**（データが無い＝不明、ではない。下記） */
export type WeeklyOpeningHoursDay = {
	/** 0 = 日曜 … 6 = 土曜 */
	dayOfWeek: number;
	spans: {
		/** 0-1439（真夜中からの分） */
		opensAtMinutes: number;
		/** 0-1439（真夜中からの分） */
		closesAtMinutes: number;
		crossesMidnight: boolean;
	}[];
};

/**
 * #1666 店舗詳細に出す «1 週間の営業時間» を組み立てる。
 *
 * ⚠️ **«その曜日に行が無い» は «定休» である。«不明» ではない。**
 * これは {@link resolveOpeningStatus} が既に採っている読み方で、あちらは
 * 「営業時間データが 1 件でもあれば、窓に重ならない日は `closed`」と判定する。
 * 表示だけ «不明» と書くと、**絞り込みでは消える店が、詳細では «分からない» と出る**。
 * 同じデータに 2 つの意味を持たせないこと。
 *
 * ⚠️ 出所の優先順位は **曜日ごと**に解決する（{@link pickPrioritySource}）。
 * 公式サイトが月〜金しか書いていない店で、土日だけ OSM を採るのが正しい。
 * 週全体で 1 つの出所に決めると、公式サイトを採った時点で土日が消える。
 * 例外は店が入れた営業時間だけで、これは週まるごと採る（{@link effectiveHoursRows}）。
 *
 * ⚠️ `restaurant_hours_exceptions`（特定日の休業・臨時営業）は **見ていない**。
 * この表は «通常の週» を表す。特定の日は {@link buildHoursExceptionDays} が別に返す。
 *
 * 行が 1 つも無いときは空配列を返す。呼び出し側は **欄ごと出さない**（#1666 の受け入れ条件 4）。
 */
export function buildWeeklyOpeningHours(allRows: readonly RestaurantOpeningHourRow[]): WeeklyOpeningHoursDay[] {
	const rows = effectiveHoursRows(allRows);
	if (rows.length === 0) return [];

	const days: WeeklyOpeningHoursDay[] = [];
	for (let dayOfWeek = 0; dayOfWeek < 7; dayOfWeek++) {
		const rowsForDay = rows.filter((r) => r.dayOfWeek === dayOfWeek);
		const source = pickPrioritySource(rowsForDay.map((r) => r.source));
		const spans = rowsForDay
			.filter((r) => r.source === source)
			.map((r) => ({
				opensAtMinutes: r.opensAtMinutes,
				closesAtMinutes: r.closesAtMinutes,
				crossesMidnight: r.crossesMidnight,
			}))
			.sort((a, b) => a.opensAtMinutes - b.opensAtMinutes || a.closesAtMinutes - b.closesAtMinutes);
		days.push({ dayOfWeek, spans });
	}
	return days;
}

/** «ふだんと違う日» の 1 日。`spans` が空なら **その日は休み** */
export type HoursExceptionDay = {
	/** YYYY-MM-DD（店の現地の日付） */
	date: string;
	spans: WeeklyOpeningHoursDay["spans"];
};

/**
 * #2194 臨時休業・特別営業を日付の順に並べる。出所の選び方は判定（{@link resolveOpeningStatus}）と同じ
 * {@link resolveEffectiveWindows} を通す。別に書くと «一覧では休み、絞り込みでは営業中» が起きる。
 */
export function buildHoursExceptionDays(rows: readonly RestaurantHoursExceptionRow[]): HoursExceptionDay[] {
	const dates = [...new Set(rows.map((row) => row.exceptionDate))].sort();
	return dates.map((date) => ({
		date,
		spans: resolveEffectiveWindows(
			[],
			rows.filter((row) => row.exceptionDate === date),
		).sort((a, b) => a.opensAtMinutes - b.opensAtMinutes),
	}));
}

/**
 * 表示に添える «どこから採ったか»。曜日ごとに違いうるので、**週で実際に採られた出所**を返す。
 *
 * ⚠️ 「1 つに決めて 1 つだけ出す」をしないこと。月〜金が公式サイト・土日が OSM の店で
 * «公式サイト» とだけ書くと、土日の出所を偽ることになる。
 */
export function usedHoursSources(allRows: readonly RestaurantOpeningHourRow[]): string[] {
	const rows = effectiveHoursRows(allRows);
	const used = new Set<string>();
	for (let dayOfWeek = 0; dayOfWeek < 7; dayOfWeek++) {
		const source = pickPrioritySource(rows.filter((r) => r.dayOfWeek === dayOfWeek).map((r) => r.source));
		if (source) used.add(source);
	}
	// ⚠️ `[...set]` は shared の tsconfig（target が古い）ではビルドが通らない
	return Array.from(used).sort();
}

/**
 * 「真夜中からの分」を `HH:MM` にする（表示用）。
 *
 * ⚠️ 0 埋めを落とさないこと。`9:0` は時刻として読めず、8 ロケールぶんの表示が壊れる。
 */
export function minutesToHhMm(minutes: number): string {
	const h = Math.floor(minutes / 60);
	const m = minutes % 60;
	return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}
