/**
 * #2194 書き出し（CSV）。予約・顧客・メニュー・営業時間と、分析の表が同じ書き方を使う。
 *
 * 【設計】
 * - **書き出したファイルは、そのまま取り込める。** 見出しは取り込みの項目（fields.ts）から取るので、ずれない。
 * - 先頭に BOM を付ける。無いと、表計算ソフトが Shift_JIS として開いて文字化けする。
 * - `= + - @` で始まる文字には `'` を付ける。客が予約の名前に式を書けるので、付けないと店の PC で動く。
 *   付けた `'` は cleanCell が取るので、取り込み直しても増えない。
 * - **空と «いいえ» と «無い» を書き分ける。** 空は «書いていない» と読まれ、取り込みが当て推量で埋める
 *   （酒の区分・直前の区分・同意した日）。
 * - 1 つの欄に並べる値は、値の中に区切りがあれば「」で囲む。囲まないと «法人/VIP» が 2 つの印になる。
 */
import { ALLERGEN_WORDS, type AllergenWord } from "./allergens";
import { parseItems } from "./amounts";
import type { TimeSlot } from "./dateTime";
import { exampleOf, IMPORT_FIELDS, type ImportKind } from "./fields";
import type { GuestRecord } from "./guests";
import type { HoursDay } from "./hours";
import { NO_SECTION, SERVING_SLOT_WORDS, type ImportedMenuItem } from "./menus";
import { isAllergyFlag } from "./personFields";
import { phoneForExport } from "./phone";
import { HIDDEN_VALUE, isNoneText, needsQuoteMark, quoteItem, splitItems } from "./text";
import type { ReservationStatus } from "../reservationStatus";

/** 数は number で渡すこと。文字で渡した «-5» は、式と区別できないので `'` が付く */
export type CsvValue = string | number | boolean | null | undefined;

const BOM = "\ufeff";

export function csvCell(value: CsvValue): string {
	if (value === null || value === undefined) return "";
	if (typeof value === "number") return Number.isFinite(value) ? String(value) : "";
	if (typeof value === "boolean") return value ? "○" : "";
	const text = needsQuoteMark(value) ? `'${value}` : value;
	return /[",\r\n]|^\s|\s$/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** 1 万行でも全部を 1 つの文字列に貯めずに、書きながら送れる形で返す */
export function* csvChunks(
	headers: readonly string[],
	rows: Iterable<readonly CsvValue[]>,
	rowsPerChunk = 500,
): Generator<string, void, undefined> {
	let buffer = `${BOM}${headers.map(csvCell).join(",")}\r\n`;
	let count = 0;
	for (const row of rows) {
		buffer += `${row.map(csvCell).join(",")}\r\n`;
		count += 1;
		if (count % rowsPerChunk === 0) {
			yield buffer;
			buffer = "";
		}
	}
	if (buffer !== "") yield buffer;
}

export const toCsv = (headers: readonly string[], rows: Iterable<readonly CsvValue[]>) =>
	[...csvChunks(headers, rows)].join("");

/** 列の並び。`id` は fields.ts の項目 */
type Column<T> = readonly [id: string, value: (row: T) => CsvValue];
export type CsvSheet = { headers: readonly string[]; rows: Iterable<readonly CsvValue[]> };

function* mapRows<T>(columns: readonly Column<T>[], rows: Iterable<T>): Generator<readonly CsvValue[]> {
	for (const row of rows) yield columns.map(([, value]) => value(row));
}

function sheet<T>(kind: ImportKind, columns: readonly Column<T>[], rows: Iterable<T>): CsvSheet {
	const labels = new Map(IMPORT_FIELDS[kind].map(({ id, label }) => [id, label]));
	return {
		headers: columns.map(([id]) => {
			const label = labels.get(id);
			if (label === undefined) throw new Error(`取り込みの項目に無い列です: ${kind}.${id}`);
			return label;
		}),
		rows: mapRows(columns, rows),
	};
}

export type ExportOptions = {
	/** 固定電話を正しく区切る（utils/phoneDisplay.ts の formatPhoneForDisplay） */
	formatPhone?: (e164: string) => string | null;
	allergens?: readonly AllergenWord[];
};

/** 読み戻したときに同じ 1 つの値になるなら、そのまま。割れる・消えるなら「」で囲む */
const joinWith = (separator: string, parse: (text: string) => readonly { text: string; isLiteral: boolean }[]) => {
	const isPaired = (text: string) => !/[()（）]/.test(text.replace(/[(（][^()（）]*[)）]/g, ""));
	return (items: readonly string[]) =>
		items
			.map((item) => {
				const read = parse(item);
				const isPlain = read.length === 1 && !read[0].isLiteral && read[0].text === item && isPaired(item);
				return isPlain ? item : quoteItem(item);
			})
			.join(separator);
};
const joined = joinWith("、", parseItems);
/** «無し» «あり» «〜アレルギー» は、アレルギーの欄では値そのものとは読まれない */
const joinedAllergies = joinWith("、", (text) =>
	isAllergyFlag(text) || isNoneText(text) || /アレルギー$/.test(text) ? [] : parseItems(text),
);
const joinedCourses = joinWith("、", (text) =>
	splitItems(text, /[、\n]/).filter(() => !/[×x*]\s?\d{1,3}\s*(?:名様?|人前?|個|つ)?\s*[,，/／]/i.test(text)),
);
const joinedTables = joinWith("、", (text) => (/\s+と\s+/.test(text) ? [] : splitItems(text, /[、,，+＋/／&＆\n]/)));
const joinedSizes = joinWith(" / ", (text) => splitItems(text, /[/／、\n]/));
/** 25:30 のように、営業日の続きのまま書く。日付と組で読んで正しくなる */
const time = (minute: number | null) =>
	minute === null ? "" : `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;

// ---------------------------------------------------------------------------
// 顧客
// ---------------------------------------------------------------------------

export type GuestExportRow = Omit<GuestRecord, "importedVisitCount"> & {
	id: string;
	/** 取り込んだぶんも足した回数 */
	visitCount: number;
	noShowCount: number;
	cancelCount: number;
	marketingAgreedOn: string | null;
};

export function guestSheet(rows: Iterable<GuestExportRow>, options: ExportOptions = {}): CsvSheet {
	return sheet<GuestExportRow>(
		"guests",
		[
			["external_id", (row) => row.id],
			["name", (row) => row.name],
			["name_kana", (row) => row.nameKana],
			["company", (row) => row.company],
			["phone", (row) => phoneForExport(row.phoneE164, options.formatPhone)],
			["email", (row) => row.email],
			["birthday", (row) => row.birthday],
			["allergies", (row) => joinedAllergies(row.allergies)],
			["preferences", (row) => row.preferences],
			["tags", (row) => joined(row.tags)],
			["note", (row) => row.note],
			["is_vip", (row) => row.isVip],
			["is_blocked", (row) => row.isBlocked],
			["visit_count", (row) => row.visitCount],
			["no_show_count", (row) => row.noShowCount],
			["cancel_count", (row) => row.cancelCount],
			["first_visit_on", (row) => row.firstVisitOn],
			["last_visit_on", (row) => row.lastVisitOn],
			["marketing_opt_in", (row) => (row.marketingOptIn ? "○" : "×")],
			["marketing_agreed_on", (row) => row.marketingAgreedOn],
		],
		rows,
	);
}

// ---------------------------------------------------------------------------
// 予約
// ---------------------------------------------------------------------------

export type ReservationExportRow = {
	/** 予約番号（店と客に見せているもの） */
	code: string;
	/** 受け付けた日時。店の時刻で `2026-12-24 13:05` */
	receivedAt: string | null;
	serviceDate: string;
	startMinute: number;
	endMinute: number | null;
	partySize: number;
	childCount: number;
	status: ReservationStatus;
	/** 画面に出している経路の名前 */
	sourceLabel: string | null;
	courses: readonly { name: string; quantity: number }[];
	tableNames: readonly string[];
	billAmount: number | null;
	staffName: string | null;
	occasion: string | null;
	guestName: string | null;
	guestNameKana: string | null;
	guestPhoneE164: string | null;
	guestEmail: string | null;
	guestCompany: string | null;
	allergies: readonly string[];
	guestRequest: string | null;
	staffNote: string | null;
};

/** 書き出しの言葉。status.ts がそのまま読める言い方にする */
export const STATUS_LABELS: Readonly<Record<ReservationStatus, string>> = {
	hold: "仮押さえ",
	requested: "承認待ち",
	confirmed: "確定",
	seated: "来店中",
	paid: "会計済み",
	left: "退店",
	cancelled: "キャンセル",
	no_show: "無断キャンセル",
	deleted: "取り消し",
};

/**
 * `canReadGuest` は、押した人が `guest:export` を持つか。無ければ、だれか分かる項目と、
 * 本人が書いた文（名前や体のことが混じる）を伏せる。**列は残す。** 消すと、並びを決めて読む表が崩れる。
 */
export function reservationSheet(
	rows: Iterable<ReservationExportRow>,
	options: ExportOptions & { canReadGuest: boolean },
): CsvSheet {
	const guarded = (value: (row: ReservationExportRow) => CsvValue) => (row: ReservationExportRow) => {
		const found = value(row);
		return options.canReadGuest || found === null || found === "" ? found : HIDDEN_VALUE;
	};
	return sheet<ReservationExportRow>(
		"past_reservations",
		[
			["external_id", (row) => row.code],
			["received_at", (row) => row.receivedAt],
			["date", (row) => row.serviceDate],
			["time", (row) => time(row.startMinute)],
			["end_time", (row) => time(row.endMinute)],
			["party", (row) => row.partySize],
			["children", (row) => row.childCount],
			["status", (row) => STATUS_LABELS[row.status]],
			["source", (row) => row.sourceLabel],
			["course", (row) => joinedCourses(row.courses.map(({ name, quantity }) => `${name}×${quantity}`))],
			["table", (row) => joinedTables(row.tableNames)],
			["bill", (row) => row.billAmount],
			["staff", (row) => row.staffName],
			["occasion", (row) => row.occasion],
			["name", guarded((row) => row.guestName)],
			["name_kana", guarded((row) => row.guestNameKana)],
			["company", guarded((row) => row.guestCompany)],
			["phone", guarded((row) => phoneForExport(row.guestPhoneE164, options.formatPhone))],
			["email", guarded((row) => row.guestEmail)],
			["allergies", guarded((row) => joinedAllergies(row.allergies))],
			["guest_request", guarded((row) => row.guestRequest)],
			["staff_note", guarded((row) => row.staffNote)],
		],
		rows,
	);
}

// ---------------------------------------------------------------------------
// メニュー
// ---------------------------------------------------------------------------

export type MenuExportRow = Omit<ImportedMenuItem, "itemId" | "allergenCandidates" | "sortOrder"> & { id: string };

const ALLERGEN_STATUS_LABELS = { unchecked: "未確認", none: "使っていない", listed: "使っている" } as const;

export function menuSheet(rows: Iterable<MenuExportRow>, options: ExportOptions = {}): CsvSheet {
	const labels = new Map((options.allergens ?? ALLERGEN_WORDS).map(({ code, label }) => [code, label]));
	const allergens = (codes: readonly string[]) => joined(codes.map((code) => labels.get(code) ?? code));
	return sheet<MenuExportRow>(
		"menus",
		[
			["item_id", (row) => row.id],
			["section", (row) => row.sectionName ?? NO_SECTION],
			["name", (row) => row.name],
			["name_en", (row) => row.nameEn],
			["description", (row) => row.description],
			["description_en", (row) => row.descriptionEn],
			["price", (row) => row.priceAmount],
			["lunch_price", (row) => row.lunchPriceAmount],
			["takeout_price", (row) => row.takeoutPriceAmount],
			["delivery_price", (row) => row.deliveryPriceAmount],
			["tax", (row) => (row.priceIncludesTax === null ? "" : row.priceIncludesTax ? "税込" : "税抜")],
			["price_note", (row) => row.priceNote],
			[
				"sizes",
				(row) =>
					joinedSizes(row.sizes.map(({ name, priceDelta }) => `${name} ${(row.priceAmount ?? 0) + priceDelta}円`)),
			],
			["is_alcohol", (row) => (row.isAlcohol ? "○" : "×")],
			["allergen_status", (row) => ALLERGEN_STATUS_LABELS[row.allergenStatus]],
			["allergens", (row) => allergens(row.allergens)],
			["may_contain", (row) => allergens(row.mayContain)],
			["labels", (row) => joined(row.labels)],
			["is_signature", (row) => row.isSignature],
			[
				"serving_slots",
				(row) =>
					row.servingSlots.length === 0
						? SERVING_SLOT_WORDS.all_day
						: row.servingSlots.map((slot) => SERVING_SLOT_WORDS[slot]).join("、"),
			],
			["is_visible", (row) => (row.isPublished ? "○" : "×")],
		],
		rows,
	);
}

// ---------------------------------------------------------------------------
// 営業時間
// ---------------------------------------------------------------------------

export type HoursExportRow = {
	storeName: string;
	/** 曜日か、特別な日の日付 */
	on: { day: HoursDay } | { date: string };
	/** 空なら休み。3 つより多いコマは «営業時間2» に «/» で続ける */
	slots: readonly TimeSlot[];
};

const DAY_LABELS = ["日", "月", "火", "水", "木", "金", "土"] as const;

export function hoursSheet(rows: Iterable<HoursExportRow>): CsvSheet {
	const ranges = (slots: readonly TimeSlot[]) =>
		slots.map(({ startMinute, endMinute }) => `${time(startMinute)}-${time(endMinute)}`).join(" / ");
	return sheet<HoursExportRow>(
		"hours",
		[
			["store", (row) => row.storeName],
			["day", (row) => ("day" in row.on ? (row.on.day === "holiday" ? "祝日" : DAY_LABELS[row.on.day]) : "")],
			["date", (row) => ("date" in row.on ? row.on.date : "")],
			["range", (row) => ranges(row.slots.slice(0, 1))],
			["range2", (row) => ranges(row.slots.slice(1))],
			["is_closed", (row) => row.slots.length === 0],
		],
		rows,
	);
}

// ---------------------------------------------------------------------------
// 空のひな形
// ---------------------------------------------------------------------------

const TEMPLATE_FIELDS: Readonly<Record<ImportKind, readonly string[]>> = {
	guests: "name,name_kana,company,phone,email,birthday,allergies,preferences,tags,note,visit_count,last_visit_on".split(
		",",
	),
	future_reservations:
		"date,time,party,children,name,name_kana,phone,email,course,table,allergies,guest_request,staff_note".split(","),
	past_reservations: "date,time,party,name,name_kana,phone,status,course,table,bill,staff_note".split(","),
	menus:
		"serving_slots,section,name,name_en,description,price,lunch_price,takeout_price,tax,is_alcohol,allergens".split(
			",",
		),
	hours: "store,day,range,range2,is_closed".split(","),
};

/** 紙の台帳を打ち込む店のための、見出しと手本 1 行だけの表。手本の行は、消し忘れても取り込まない */
export function templateCsv(kind: ImportKind): string {
	const labels = new Map(IMPORT_FIELDS[kind].map(({ id, label }) => [id, label]));
	const fields = TEMPLATE_FIELDS[kind];
	return toCsv(
		fields.map((id) => labels.get(id) ?? ""),
		[fields.map((id) => exampleOf(kind, id))],
	);
}
