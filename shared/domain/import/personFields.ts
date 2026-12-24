/** #2194 客・予約の両方にある «人» の項目（名前・読み・会社・電話・メール・アレルギー）を読む。 */
import type { RowReader } from "./convert";
import type { NoteCode } from "./notes";
import { parseItems } from "./amounts";
import { parseEmails, parseKana, parseName } from "./person";
import { parsePhones, type PhoneOptions } from "./phone";
import { isNoneText, nfkc } from "./text";

export type PersonFields = {
	name: string | null;
	nameKana: string | null;
	company: string | null;
	phoneE164: string | null;
	email: string | null;
	allergies: readonly string[];
	/** 置き場の無い情報（2 つめの電話・読めなかった値・書き添え）。メモへ入れ、黙って捨てない */
	remarks: readonly string[];
};

export function parsePersonFields(reader: RowReader, options: PhoneOptions): PersonFields {
	const remarks: string[] = [];
	const name = readName(reader, remarks);
	const phoneE164 = readPhone(reader, options, remarks);

	const rawEmail = reader.get("email");
	const emails = parseEmails(rawEmail);
	if (emails.issue) reader.note("check", "email", emails.issue, rawEmail, emails.emails[0] ?? null);
	if (emails.issue === "email_invalid" && emails.emails.length === 0) remarks.push(`メール: ${rawEmail}`);
	if (emails.emails.length > 1) {
		reader.note("fixed", "email", "email_second_moved", rawEmail, emails.emails[0]);
		remarks.push(`メール2: ${emails.emails.slice(1).join("、")}`);
	}
	return { ...name, phoneE164, email: emails.emails[0] ?? null, allergies: readAllergies(reader), remarks };
}

function readName(reader: RowReader, remarks: string[]): Pick<PersonFields, "name" | "nameKana" | "company"> {
	const whole = reader.get("name");
	const joined = [reader.get("last_name"), reader.get("first_name")].filter((part) => part !== "").join(" ");
	const rawName = whole || joined;
	const parsed = parseName(rawName);
	for (const fix of parsed.fixes) reader.note("fixed", "name", fix, rawName, parsed.name);
	if (parsed.issue) reader.note("check", "name", parsed.issue, rawName, parsed.name);
	if (parsed.rest) remarks.push(`名前の書き添え: ${parsed.rest}`);

	const rawKana =
		reader.get("name_kana") ||
		[reader.get("last_name_kana"), reader.get("first_name_kana")].filter((part) => part !== "").join(" ");
	const kana = parseKana(rawKana);
	if (kana.issue) reader.note("check", "name_kana", kana.issue, rawKana, kana.kana);
	else if (kana.isChanged && kana.kana !== null) reader.note("fixed", "name_kana", "kana_unified", rawKana, kana.kana);

	const nameKana = kana.kana ?? (parsed.kana === null ? null : parseKana(parsed.kana).kana);
	const company = reader.get("company") || parsed.company;
	let name = parsed.name;
	if (name === null && nameKana !== null) {
		name = nameKana;
		reader.note("fixed", "name", "name_from_kana", rawName, name);
	} else if (name === null && company) {
		name = company;
		reader.note("fixed", "name", "name_from_company", rawName, name);
	}
	return {
		name: name === null ? null : reader.cut("name", name, 100),
		nameKana: nameKana === null ? null : reader.cut("name_kana", nameKana, 100),
		company: company ? reader.cut("company", company, 100) : null,
	};
}

/** 直し方に当て推量が入るもの。別の人に掛かるかもしれないので、見てもらう */
const PHONE_GUESSES: ReadonlySet<NoteCode> = new Set<NoteCode>(["phone_area_code_added", "phone_letter_fixed"]);

function readPhone(reader: RowReader, options: PhoneOptions, remarks: string[]): string | null {
	const found: { e164: string; isMobile: boolean }[] = [];
	for (const field of ["phone", "phone2"]) {
		const raw = reader.get(field);
		const parsed = parsePhones(raw, options);
		if (parsed.issue) {
			reader.note("check", field, parsed.issue, raw, parsed.phones[0]?.e164 ?? null);
			// 仮の番号（000-0000-0000）は情報ではないので残さない
			if (parsed.issue !== "phone_placeholder") remarks.push(`電話: ${raw}`);
		}
		for (const fix of parsed.fixes)
			reader.note(PHONE_GUESSES.has(fix) ? "check" : "fixed", field, fix, raw, parsed.phones[0]?.e164 ?? null);
		if (parsed.rest && !parsed.issue) {
			reader.note("fixed", field, "phone_text_moved", raw, parsed.phones[0]?.e164 ?? null);
			remarks.push(`電話の書き添え: ${parsed.rest}`);
		}
		for (const phone of parsed.phones) if (!found.some(({ e164 }) => e164 === phone.e164)) found.push(phone);
	}
	// SMS の届く番号を主にする。同じ種類なら、元のファイルで先に書いてある方
	found.sort((a, b) => Number(b.isMobile) - Number(a.isMobile));
	if (found.length > 1) {
		const others = found.slice(1).map(({ e164 }) => e164.replace(/^\+81/, "0"));
		reader.note("fixed", "phone", "phone_second_moved", others.join("、"), found[0].e164);
		remarks.push(`電話2: ${others.join("、")}`);
	}
	return found[0]?.e164 ?? null;
}

const ALLERGY_YES = /^(?:(?:アレルギー)?(?:有|有り|あり|あります)|○|〇|◯|✓|✔|はい|該当|1|true|t|yes|y)$/i;
const ALLERGY_NO = /^(?:[×✕✖x\-ー]|いいえ|該当しない|非該当|0|false|f|no|n)$/i;
/** «有無» だけを書いた欄か。何のアレルギーかは書いていない */
export const isAllergyFlag = (text: string) => ALLERGY_YES.test(text.trim()) || ALLERGY_NO.test(text.trim());

/**
 * アレルギー。**読めない言葉も捨てない。** 食べ物の名前だけに絞ろうとすると、知らない言葉を落とした
 * ときに «アレルギー無し» に見えてしまう。
 */
function readAllergies(reader: RowReader): readonly string[] {
	const raw = reader.get("allergies");
	if (raw === "") return [];
	const flag = nfkc(raw).trim();
	// «有» とだけある欄。何のアレルギーかは分からないが、有ることは残す
	if (ALLERGY_YES.test(flag)) return ["あり（内容は未確認）"];
	if (ALLERGY_NO.test(flag) || isNoneText(flag)) return [];
	return parseItems(raw)
		.filter(({ text, isLiteral }) => isLiteral || !isNoneText(text))
		.map(({ text, isLiteral }) =>
			reader.cut("allergies", isLiteral ? text : text.replace(/^(.+)アレルギー$/, "$1"), 100),
		);
}
