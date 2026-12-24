/** #2194 客の表を読む。 */
import { parseCount, parseFlag, parseList } from "./amounts";
import type { ColumnMap } from "./columns";
import { convertRows, type RowEdits, type RowReader } from "./convert";
import { inferDateOrder, parseDate, type DateOptions, type DateOrder } from "./dateTime";
import type { ImportRow } from "./notes";
import { parsePersonFields } from "./personFields";
import type { ImportTable } from "./read";
import { cleanCell, kanaKey, nameKey, nfkc, shortHash } from "./text";

/** `booking.guests` に入れる値。項目の名前は DB の列と 1 対 1（`nameKana` ↔ `name_kana`） */
export type GuestRecord = {
	name: string;
	nameKana: string | null;
	company: string | null;
	phoneE164: string | null;
	email: string | null;
	birthday: string | null;
	allergies: readonly string[];
	preferences: string | null;
	note: string | null;
	tags: readonly string[];
	isVip: boolean;
	isBlocked: boolean;
	/** 同意した証拠（日付）のある行だけ true。元の台帳の «○» だけでは true にしない */
	marketingOptIn: boolean;
	importedVisitCount: number;
	firstVisitOn: string | null;
	lastVisitOn: string | null;
};

export type ImportedGuest = GuestRecord & {
	/** 元の台帳の顧客番号。もう一度上げたときに同じ客だと分かるための控え */
	externalId: string | null;
	/** お知らせを断った印。既にいる客の «同意あり» を取り消す */
	marketingOptOut: boolean;
	/** 同意した日。booking.guest_consents へ入れる */
	marketingAgreedOn: string | null;
};

export type GuestConvertOptions = {
	/** 店の今日 */
	today: string;
	timeZone?: string;
	/** 市外局番の無い番号に付ける、店の市外局番 */
	areaCode?: string | null;
	edits?: RowEdits;
};

/** 置き場の無い «前の台帳の回数» をメモへ入れるときの書き出し */
export const PREVIOUS_LEDGER = "前の台帳の";

const LIMITS = { preferences: 1000, note: 4000 } as const;

/** 列の全部を見て、«月/日/年» か «日/月/年» かを決める */
export function columnDateOrder(table: ImportTable, map: ColumnMap, field: string): DateOrder | null {
	const column = map.columns.find((candidate) => candidate.field === field);
	if (!column) return null;
	const values = function* () {
		for (const row of table.rows) yield cleanCell(row.cells[column.index]);
	};
	return inferDateOrder(values());
}

/** 日付の項目を読み、書き留める。読めなかった値は remarks に残す */
export function readDateField(
	reader: RowReader,
	field: string,
	label: string,
	options: DateOptions,
	remarks: string[] | null,
): string | null {
	const raw = reader.get(field);
	const parsed = parseDate(raw, options);
	for (const fix of parsed.fixes) reader.note("fixed", field, fix, raw, parsed.date);
	for (const guess of parsed.guesses) reader.note("check", field, guess, raw, parsed.date);
	if (parsed.issue) {
		reader.note(parsed.partial === null ? "check" : "fixed", field, parsed.issue, raw, parsed.partial);
		remarks?.push(`${label}: ${parsed.partial ?? raw}`);
	}
	return parsed.date;
}

export function convertGuests(
	table: ImportTable,
	map: ColumnMap,
	options: GuestConvertOptions,
): readonly ImportRow<ImportedGuest>[] {
	const dateOptions = (field: string, purpose: DateOptions["purpose"]): DateOptions => ({
		purpose,
		today: options.today,
		timeZone: options.timeZone,
		order: columnDateOrder(table, map, field),
	});
	const birthday = dateOptions("birthday", "birthday");
	const firstVisit = dateOptions("first_visit_on", "past");
	const lastVisit = dateOptions("last_visit_on", "past");
	const agreedOn = dateOptions("marketing_agreed_on", "past");

	return convertRows<ImportedGuest>(table, map, options.edits, (reader) => {
		const person = parsePersonFields(reader, { areaCode: options.areaCode });
		const remarks = [...person.remarks];
		const count = (field: string): number | null => {
			const raw = reader.get(field);
			const parsed = parseCount(raw);
			if (parsed.issue) reader.note("check", field, parsed.issue, raw);
			return parsed.value;
		};
		const flag = (field: string): boolean => {
			const raw = reader.get(field);
			const parsed = parseFlag(raw);
			if (parsed.issue) reader.note("check", field, parsed.issue, raw);
			return parsed.value ?? false;
		};

		const born = readDateField(reader, "birthday", "誕生日", birthday, remarks);
		const first = readDateField(reader, "first_visit_on", "初めての来店", firstVisit, remarks);
		const last = readDateField(reader, "last_visit_on", "最後の来店", lastVisit, remarks);
		const visits = count("visit_count");
		for (const [field, label] of [
			["no_show_count", `${PREVIOUS_LEDGER}無断キャンセル`],
			["cancel_count", `${PREVIOUS_LEDGER}キャンセル`],
		]) {
			const value = count(field);
			if (value) remarks.push(`${label}: ${value} 回`);
		}
		const consent = readConsent(reader, agreedOn);

		let preferences = reader.get("preferences");
		if (preferences.length > LIMITS.preferences) {
			remarks.push(`好み: ${preferences}`);
			reader.note("fixed", "preferences", "kept_in_note", preferences.slice(0, 50));
			preferences = "";
		}
		const extras = reader.extras();
		const note = [reader.get("note"), ...remarks, ...extras].filter((line) => line !== "").join("\n");

		if (person.name === null) reader.note("blocked", "name", "name_missing", reader.get("name"));
		const externalId = nfkc(reader.get("external_id")).trim() || null;
		const record: ImportedGuest | null =
			person.name === null
				? null
				: {
						externalId,
						name: person.name,
						nameKana: person.nameKana,
						company: person.company,
						phoneE164: person.phoneE164,
						email: person.email,
						birthday: born,
						allergies: person.allergies,
						preferences: preferences || null,
						note: note === "" ? null : reader.cut("note", note, LIMITS.note),
						tags: parseList(reader.get("tags"), 20).map((tag) => reader.cut("tags", tag, 50)),
						isVip: flag("is_vip"),
						isBlocked: flag("is_blocked"),
						...consent,
						// 来店日だけがある客も «初めて» ではない
						importedVisitCount: visits ?? (last !== null || first !== null ? 1 : 0),
						firstVisitOn: first,
						lastVisitOn: last,
					};
		return { key: guestKey(record, reader.rowNo), record };
	});
}

/**
 * 広告の同意は «なし» が既定。元の台帳に «同意した日» があるときだけ «あり» にする。
 * «○» だけでは、だれがいつ何に同意したのか示せない。
 */
function readConsent(
	reader: RowReader,
	options: DateOptions,
): Pick<ImportedGuest, "marketingOptIn" | "marketingOptOut" | "marketingAgreedOn"> {
	const rawIn = reader.get("marketing_opt_in");
	const isRefused =
		/停止|拒否|不要|しない|不可/.test(rawIn) || parseFlag(reader.get("marketing_opt_out")).value === true;
	const wants = !isRefused && parseFlag(rawIn).value;
	const agreedOn = readDateField(reader, "marketing_agreed_on", "お知らせに同意した日", options, null);
	const isGranted = !isRefused && wants !== false && agreedOn !== null;
	if (wants === true && agreedOn === null) reader.note("fixed", "marketing_opt_in", "consent_without_evidence", rawIn);
	return {
		marketingOptIn: isGranted,
		// «×» は «聞いていない» だけのこともあるので、既にある同意は取り消さない。断ったと分かるときだけ
		marketingOptOut: isRefused,
		marketingAgreedOn: isGranted ? agreedOn : null,
	};
}

/** 顧客番号 → 電話と名前 → 名前と読みと誕生日、の順に強い鍵を選ぶ */
export function guestKey(record: ImportedGuest | null, rowNo: number): string {
	if (record === null) return `row:${rowNo}`;
	if (record.externalId) return `id:${record.externalId}`;
	const name = nameKey(record.name);
	if (record.phoneE164) return `tel:${shortHash(`${record.phoneE164}|${name}`)}`;
	if (record.email) return `mail:${shortHash(`${record.email}|${name}`)}`;
	return `name:${shortHash(`${name}|${kanaKey(record.nameKana)}|${record.birthday ?? ""}`)}`;
}
