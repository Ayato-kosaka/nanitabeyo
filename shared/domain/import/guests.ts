/** #2194 客の表を読む。 */
import { cutText } from "../storableText";
import { parseCount, parseFlag, parseList } from "./amounts";
import type { ColumnMap } from "./columns";
import { convertRows, type RowEdits, type RowReader } from "./convert";
import { inferDateOrder, parseDate, type DateOptions, type DateOrder } from "./dateTime";
import type { ImportRow } from "./notes";
import { parsePersonFields } from "./personFields";
import type { ImportTable } from "./read";
import { cleanCell, isBlankWord, kanaKey, nameKey, nfkc, shortHash } from "./text";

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
		const count = (field: string, label: string): number | null => {
			const raw = reader.get(field);
			const parsed = parseCount(raw);
			if (parsed.issue) {
				reader.note("check", field, parsed.issue, raw);
				remarks.push(`${label}: ${raw}`);
			}
			return parsed.value;
		};

		const born = readDateField(reader, "birthday", "誕生日", birthday, remarks);
		const first = readDateField(reader, "first_visit_on", "初回来店日", firstVisit, remarks);
		const last = readDateField(reader, "last_visit_on", "最終来店日", lastVisit, remarks);
		const visits = count("visit_count", `${PREVIOUS_LEDGER}来店回数`);
		for (const [field, label] of [
			["no_show_count", `${PREVIOUS_LEDGER}無断キャンセル`],
			["cancel_count", `${PREVIOUS_LEDGER}キャンセル`],
		]) {
			const value = count(field, label);
			if (value) remarks.push(`${label}: ${value} 回`);
		}
		const consent = readConsent(reader, agreedOn);
		const rawVip = reader.get("is_vip");
		const vip = parseFlag(rawVip);
		if (vip.issue) {
			reader.note("check", "is_vip", vip.issue, rawVip);
			remarks.push(`重要顧客: ${rawVip}`);
		}
		const isBlocked = readBlocked(reader, remarks);

		let preferences = reader.get("preferences");
		if (preferences.length > LIMITS.preferences) {
			remarks.push(`好み: ${preferences}`);
			reader.note("fixed", "preferences", "kept_in_note", cutText(preferences, 50));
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
						isVip: vip.value ?? false,
						isBlocked,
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
 * お断りの印。«はい / いいえ» のほかに «NG» «出入禁止» «2024/3 無断キャンセル» のような文が入る。
 * **読めない言葉を «いいえ» にすると、店が断った客の予約がそのまま通る。** 書いてあれば印を付け、
 * 言葉はメモに残して店に見てもらう
 */
function readBlocked(reader: RowReader, remarks: string[]): boolean {
	const raw = reader.get("is_blocked");
	const text = nfkc(raw).replace(/\s/g, "").toLowerCase();
	if (isBlankWord(text) || /^(?:可|来店可|入店可|ok|通常|正常|一般|問題なし|対象外)$/.test(text)) return false;
	const { value } = parseFlag(raw);
	if (value !== null && text !== "ng") return value;
	if (text === "ng") return true;
	const isLifted = /解除|(?:では|じゃ|して)(?:い)?ない|問題(?:な|無)し/.test(text);
	reader.note("check", "is_blocked", isLifted ? "blocked_lifted" : "blocked_assumed", raw, isLifted ? "false" : "true");
	remarks.push(`予約のお断り: ${raw}`);
	return !isLifted;
}

/** お知らせを断った・やめた、と読める言葉 */
const REFUSED =
	/停止|拒否|拒絶|不要|しない|不可|解除|退会|脱退|辞退|未承諾|未同意|非承諾|不承諾|不同意|断|中止|いらない|希望な|配信外|^ng$|opt-?out|unsubscribe/;
/** 断りの列にあって «いまも受け取っている» と読める言葉 */
const STILL_SENT =
	/^(?:(?:配信|受信|登録)中|有効|継続中?|(?:配信|受信)(?:する|可|ok)|受け取る)$|(?:停止|解除|退会|脱退|拒否|断り?|申し?出|申請)(?:は|を)?(?:して(?:い)?ない|なし|無し|せず)$|^未(?:停止|解除|登録|設定)?$/;

/**
 * 広告の同意は «なし» が既定。元の台帳に «同意した日» があるときだけ «あり» にする。
 * «○» だけでは、だれがいつ何に同意したのか示せない。
 * **断ったかどうか読めない言葉は、同意にしない。** 断った人へ広告を送ると、店が法律に触れる。
 */
function readConsent(
	reader: RowReader,
	options: DateOptions,
): Pick<ImportedGuest, "marketingOptIn" | "marketingOptOut" | "marketingAgreedOn"> {
	const keyOf = (field: string) => nfkc(reader.get(field)).replace(/\s/g, "").toLowerCase();
	const [rawIn, rawOut] = [reader.get("marketing_opt_in"), reader.get("marketing_opt_out")];
	const [textIn, textOut] = [keyOf("marketing_opt_in"), keyOf("marketing_opt_out")];
	const wanted = parseFlag(rawIn);

	let isUnclear = false;
	const isRefusedInOut = (): boolean => {
		if (isBlankWord(textOut) || STILL_SENT.test(textOut)) return false;
		const flag = parseFlag(rawOut).value;
		// «済» «2024/3/1»。断りの列に何か書いてあれば、断っている
		if (flag === null && !REFUSED.test(textOut) && !/\d|済/.test(textOut)) isUnclear = true;
		return flag !== false || textOut === "ng";
	};
	const isRefused = REFUSED.test(textIn) || isRefusedInOut();
	// «×» は «聞いていない» だけのこともある。読めない言葉（«保留» など）も、同意とは言えない
	const isDenied = wanted.value === false || (wanted.value === null && wanted.issue !== null && !/\d/.test(textIn));
	if (isUnclear) reader.note("check", "marketing_opt_out", "consent_unclear", rawOut);
	if (!isRefused && wanted.issue !== null) reader.note("check", "marketing_opt_in", "consent_unclear", rawIn);
	const agreedOn = readDateField(reader, "marketing_agreed_on", "お知らせに同意した日", options, null);
	const isGranted = !isRefused && !isDenied && agreedOn !== null;
	if (!isRefused && wanted.value === true && agreedOn === null)
		reader.note("fixed", "marketing_opt_in", "consent_without_evidence", rawIn);
	return {
		marketingOptIn: isGranted,
		// «×» では、既にある同意は取り消さない。断ったと分かるときだけ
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
