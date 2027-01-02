/**
 * #2194 取り込みで «直した所» と «人が見るべき所»。
 *
 * 【設計】
 * - 文は持たない（台帳の断る理由と同じ流儀）。画面が code で文を選び、before → after を並べる。
 * - level の意味は 3 つだけ。fixed = 直したので見なくてよい / check = 取り込めるが店に確かめてほしい /
 *   blocked = このままでは入れられない（直すまで «飛ばす» に数える）。
 * - ⚠️ before / after は客の情報そのもの。ログ・例外・外部のサービスへ出さない。
 */

export type NoteLevel = "fixed" | "check" | "blocked";

export const NOTE_CODES = [
	// 電話
	"phone_zero_restored",
	"phone_country_code",
	"phone_text_moved",
	"phone_second_moved",
	"phone_area_code_added",
	"phone_letter_fixed",
	"phone_too_short",
	"phone_too_long",
	"phone_no_area_code",
	"phone_exponent",
	"phone_placeholder",
	"phone_unknown",
	// メール
	"email_second_moved",
	"email_invalid",
	"email_suspicious",
	// 名前・読み
	"name_honorific_removed",
	"name_note_moved",
	"name_company_split",
	"name_kana_split",
	"name_from_kana",
	"name_from_company",
	"name_missing",
	"name_test",
	"name_broken",
	"kana_unified",
	"kana_not_kana",
	// 日付・時刻・長さ
	"date_era",
	"date_serial",
	"date_year_guessed",
	"date_order_guessed",
	"date_no_year",
	"date_partial",
	"date_invalid",
	"date_future",
	"date_too_old",
	"time_serial",
	"time_late_night",
	"time_missing",
	"time_invalid",
	"duration_invalid",
	"end_before_start",
	// 数・お金
	"count_range",
	"count_approx",
	"count_invalid",
	"count_missing",
	"count_child_unclear",
	"count_extra",
	"count_multiplied",
	"price_range",
	"price_multiple",
	"price_on_request",
	"price_invalid",
	"price_missing",
	"price_tax_differs",
	"lunch_price_alone",
	"price_to_sizes",
	// 予約
	"status_unknown",
	"status_tentative",
	"status_assumed",
	"course_unknown",
	"table_unknown",
	// メニュー
	"section_carried",
	"serving_slots_unknown",
	"alcohol_guessed",
	"alcohol_unclear",
	"allergen_unknown",
	"allergen_needs_confirm",
	// 営業時間
	"day_unknown",
	"hours_invalid",
	"hours_ambiguous",
	"hours_overlap",
	"store_unknown",
	// 共通
	"flag_unknown",
	"blocked_assumed",
	"blocked_lifted",
	"consent_unclear",
	"consent_without_evidence",
	"kept_in_note",
	"too_long",
	"too_many_cells",
	"broken_text",
	"required_missing",
] as const;
export type NoteCode = (typeof NOTE_CODES)[number];

export type RowNote = {
	level: NoteLevel;
	/** どの項目か（fields.ts の項目名） */
	field: string;
	code: NoteCode;
	/** 元のファイルの値 */
	before: string;
	/** 直したあとの値。値を入れなかったときは null */
	after: string | null;
};

export type RowSkipReason = "by_store" | "heading" | "example";

/** 1 行を読んだ結果。record が null の行は、このままでは入れられない */
export type ImportRow<R> = {
	/** 元のファイルの何行目か（見出しと空行も数えた、表計算ソフトの行番号） */
	rowNo: number;
	/** もう一度上げたときに同じ行だと分かるための鍵 */
	key: string;
	record: R | null;
	/** 直す必要が無く、入れもしない行。by_store = 店が «この行は入れない» を選んだ / heading = 見出しだけの行 / example = ひな形の見本の行 */
	skipReason: RowSkipReason | null;
	notes: readonly RowNote[];
};

/** «直したほうがよい 12 行» を出すための数え上げ */
export type NoteSummary = {
	rowsFixed: number;
	rowsToCheck: number;
	rowsBlocked: number;
	/** 種類ごと。人が見るものを先に、多い順 */
	groups: readonly { level: NoteLevel; field: string; code: NoteCode; count: number; rowNos: readonly number[] }[];
};

const LEVEL_ORDER: Readonly<Record<NoteLevel, number>> = { blocked: 0, check: 1, fixed: 2 };
/** 1 つの種類で持つ行番号の数。5 万行の全部を画面へ渡さない */
const MAX_ROW_NOS = 200;

export function summarizeNotes(rows: readonly ImportRow<unknown>[]): NoteSummary {
	const groups = new Map<
		string,
		{ level: NoteLevel; field: string; code: NoteCode; count: number; rowNos: number[] }
	>();
	const totals = { fixed: 0, check: 0, blocked: 0 };
	for (const row of rows) {
		if (row.skipReason !== null) continue;
		let worst: NoteLevel | null = null;
		for (const note of row.notes) {
			if (worst === null || LEVEL_ORDER[note.level] < LEVEL_ORDER[worst]) worst = note.level;
			const id = `${note.level}|${note.field}|${note.code}`;
			let group = groups.get(id);
			if (!group) {
				group = { level: note.level, field: note.field, code: note.code, count: 0, rowNos: [] };
				groups.set(id, group);
			}
			if (group.rowNos[group.rowNos.length - 1] === row.rowNo) continue;
			group.count += 1;
			if (group.rowNos.length < MAX_ROW_NOS) group.rowNos.push(row.rowNo);
		}
		if (worst) totals[worst] += 1;
	}
	return {
		rowsFixed: totals.fixed,
		rowsToCheck: totals.check,
		rowsBlocked: totals.blocked,
		groups: [...groups.values()].sort((a, b) => LEVEL_ORDER[a.level] - LEVEL_ORDER[b.level] || b.count - a.count),
	};
}
