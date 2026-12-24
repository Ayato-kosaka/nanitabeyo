/**
 * #2194 取り込みの電話番号。表計算ソフトを一度通った番号は、ほぼ必ずどこかが壊れている。
 *
 * 【設計】
 * - 直すのは «直し方が 1 通りに決まるもの» だけ（落ちた先頭の 0・全角・国番号）。桁が足りない番号に
 *   数字を補ったり、似た番号へ寄せたりしない。別の客に電話が掛かる。
 * - 番号計画の表は持たない（依存なしで動かすため）。桁数と先頭だけで見る。
 *   見やすい区切りは utils/phoneDisplay.ts が正で、書き出しのときに渡してもらう。
 */
import type { NoteCode } from "./notes";
import { foldWidth, isBlankWord, MAX_VALUE_LENGTH } from "./text";

export type ParsedPhone = {
	/** `+819000001234`。DB の phone_e164 と同じ形 */
	e164: string;
	/** SMS が届く番号か。2 つあるときは、こちらを主な番号にする */
	isMobile: boolean;
};

export type PhoneResult = {
	phones: readonly ParsedPhone[];
	fixes: readonly NoteCode[];
	issue: NoteCode | null;
	/** 番号のほかに書いてあったこと（«奥様» «内線 12»）。メモへ移す */
	rest: string;
};

export type PhoneOptions = {
	/** 市外局番の無い番号（1234-5678）に付ける、店の市外局番 */
	areaCode?: string | null;
};

type One = { phone: ParsedPhone; fixes: NoteCode[] } | { issue: NoteCode };

const MOBILE = /^0[6-9]0[1-9]\d{7}$/;
const MOBILE_OR_IP = /^0[5-9]0\d{8}$/;
const FIXED = /^0[1-9]\d{8}$/;
/** 11 桁になるはずの先頭。10 桁で来たら 1 桁足りない */
const NEEDS_ELEVEN = /^0[5-9]0/;

function fromNational(digits: string, fixes: NoteCode[]): One {
	if (/^(\d)\1+$/.test(digits) || /^0\d{1,2}0{8}$/.test(digits)) return { issue: "phone_placeholder" };
	if (digits.length === 11 && MOBILE_OR_IP.test(digits)) {
		// 0800 は通話料無料の番号で、SMS は届かない
		return { phone: { e164: `+81${digits.slice(1)}`, isMobile: isJapaneseMobile(digits) }, fixes };
	}
	if (digits.length === 10 && FIXED.test(digits) && !NEEDS_ELEVEN.test(digits))
		return { phone: { e164: `+81${digits.slice(1)}`, isMobile: false }, fixes };
	if (digits.length > 11 || (digits.length === 11 && !NEEDS_ELEVEN.test(digits))) return { issue: "phone_too_long" };
	if (digits.length === 10 || digits.length === 9) return { issue: "phone_too_short" };
	return { issue: "phone_unknown" };
}

const isJapaneseMobile = (national: string) => MOBILE.test(national) || /^0[679]00\d{7}$/.test(national);

function fromDigits(digits: string, hasPlus: boolean, areaCode: string | null): One {
	if (hasPlus) {
		if (digits.startsWith("81")) return fromNational(`0${digits.slice(2).replace(/^0/, "")}`, ["phone_country_code"]);
		if (/^[1-9]\d{6,14}$/.test(digits)) return { phone: { e164: `+${digits}`, isMobile: false }, fixes: [] };
		return { issue: "phone_unknown" };
	}
	// 国際電話の掛け方（010-81-…・0081…）と、+ だけが落ちた国番号
	if (/^(?:01081|0081)0?\d{9,10}$/.test(digits))
		return fromNational(`0${digits.replace(/^(?:01081|0081)0?/, "")}`, ["phone_country_code"]);
	if (/^010[1-9]\d{8,}$/.test(digits)) return fromDigits(digits.slice(3), true, areaCode);
	if (/^81(?:[5-9]0\d{8}|[1-9]\d{8})$/.test(digits)) return fromNational(`0${digits.slice(2)}`, ["phone_country_code"]);
	if (digits.startsWith("0") && digits.length >= 9) return fromNational(digits, []);
	// 表計算ソフトが数として読み、先頭の 0 を落としたもの
	if (/^[5-9]0\d{8}$/.test(digits) || /^[1-9]\d{8}$/.test(digits))
		return fromNational(`0${digits}`, ["phone_zero_restored"]);
	if (digits.length >= 6 && digits.length <= 8) {
		const area = areaCode ? areaCode.replace(/\D/g, "") : "";
		if (area && area.length + digits.length === 10) {
			const full = fromNational(`${area}${digits}`, []);
			return "phone" in full ? { phone: full.phone, fixes: ["phone_area_code_added"] } : full;
		}
		return { issue: "phone_no_area_code" };
	}
	if (digits.length < 6) return { issue: "phone_too_short" };
	return { issue: digits.length > 11 ? "phone_too_long" : "phone_unknown" };
}

/** 区切りなしで 2 つつながった番号（«0900000000103000000 02»）を割る。割り方が 1 通りのときだけ */
function splitJoined(digits: string): [string, string] | null {
	const found: [string, string][] = [];
	for (const at of [10, 11]) {
		const pair: [string, string] = [digits.slice(0, at), digits.slice(at)];
		if (pair.every((part) => part.startsWith("0") && "phone" in fromNational(part, []))) found.push(pair);
	}
	return found.length === 1 ? found[0] : null;
}

/**
 * 空白だけで区切られた 2 つの番号。«090 0000 0001» のような 1 つの番号は割らない。
 * 国番号つきは 7 桁から番号として通るので、前から取ると «+44 20 7946 …» を途中で切ってしまう。
 * 割り方が 1 通りに決まるときだけ割り、決まらなければそのまま返す（読めない番号としてメモに残る）
 */
function splitBySpace(piece: string): string[] {
	const tokens = piece.split(/\s+/);
	if (piece.includes("+")) {
		const isNumber = (part: string) =>
			/^(?:0|\+)/.test(part) && "phone" in fromDigits(part.replace(/\D/g, ""), part.includes("+"), null);
		const pairs = tokens
			.map((_, at) => [tokens.slice(0, at).join(""), tokens.slice(at).join("")])
			.filter((pair) => pair.every(isNumber));
		return pairs.length === 1 ? pairs[0] : [piece];
	}
	const groups: string[] = [];
	let current = "";
	for (const token of tokens) {
		const digits = current.replace(/\D/g, "");
		if (current !== "" && "phone" in fromDigits(digits, false, null)) {
			groups.push(current);
			current = token;
		} else current += token;
	}
	groups.push(current);
	return groups;
}

/** 番号の «種類» を表すだけの言葉。メモに残しても役に立たない */
const LABELS =
	/(?:携帯電話|携帯|自宅|固定|会社|勤務先|電話番号|電話|番号|本人|ご本人|または|もしくは|又は|及び|および)[:.]?/g;
const LATIN_LABELS = /(^|[^a-z])(?:tel|phone|mobile|home|work|cell|or|and)(?![a-z])[:.]?/gi;

const FAX = "(?:fax|ファックス|ファクス|ファクシミリ)";
/** «TEL/FAX 03-…» は 1 つの番号で両方を受ける。電話として使ってよい */
const PHONE_AND_FAX = new RegExp(`(?:tel|電話)\\s*[/・&兼]\\s*${FAX}|${FAX}\\s*[/・&兼]\\s*(?:tel|電話)`, "gi");
const FAX_BEFORE_NUMBER = new RegExp(`${FAX}\\s*(?:番号)?\\s*[:.]?\\s*([+(]?\\d[\\d()\\-. ]{4,}\\d)`, "gi");
const FAX_AFTER_NUMBER = new RegExp(`([+(]?\\d[\\d()\\-. ]{4,}\\d)\\s*\\(?\\s*${FAX}\\s*\\)?`, "gi");

/** 手で打った 0 と O、1 と l の取り違え。ほとんどが数字の並びだけを直す */
function fixLetters(text: string): string {
	return text.replace(/[a-z]?[\doil(][\doil()\-. ]{8,}[\doil][a-z]?/gi, (run) => {
		const isPlain = /^[\doil()\-. ]+$/i.test(run) && /[oil]/i.test(run);
		if (!isPlain || run.replace(/\D/g, "").length < 7) return run;
		return run.replace(/o/gi, "0").replace(/[il]/gi, "1");
	});
}

export function parsePhones(raw: string, options: PhoneOptions = {}): PhoneResult {
	const empty: PhoneResult = { phones: [], fixes: [], issue: null, rest: "" };
	if (raw.length > MAX_VALUE_LENGTH) return { ...empty, issue: "phone_unknown" };
	// «ー» は数字の間にあるときだけハイフン。«マネージャー» の長音は残す
	let text = foldWidth(raw)
		.replace(/([\d)])\s*[‐‑‒–—―−ー⁻─━₋]+\s*(?=[\d(])/g, "$1-")
		.trim();
	if (isBlankWord(text) || /^(?:非通知|番号非通知|公衆電話|電話なし|なし.*)$/.test(text)) return empty;
	// 9.0E+09 は下の桁が失われている。元のファイルを文字として保存し直すしかない
	if (/^\d(?:\.\d+)?e\+?\d+$/i.test(text)) return { ...empty, issue: "phone_exponent" };
	text = text.replace(/^(\d+)\.0+$/, "$1");

	const rests: string[] = [];
	const fixes = new Set<NoteCode>();
	const lettersFixed = fixLetters(text);
	if (lettersFixed !== text) fixes.add("phone_letter_fixed");
	// FAX の番号へは電話も SMS も届かない。客の番号にはせず、メモに残す
	text = lettersFixed.replace(PHONE_AND_FAX, "/");
	for (const pattern of [FAX_BEFORE_NUMBER, FAX_AFTER_NUMBER])
		text = text.replace(pattern, (_, number: string) => {
			rests.push(`FAX ${number.trim()}`);
			return "/";
		});
	text = text.replace(/(?:内線|ext\.?)\s*[:#]?\s*\d+/gi, (extension) => {
		rests.push(extension.trim());
		return "/";
	});
	text = text.replace(LABELS, "/").replace(LATIN_LABELS, "$1/");

	const phones: ParsedPhone[] = [];
	let issue: NoteCode | null = null;
	const pieces = text.split(/[^\d+()\-. ]+/);
	for (const word of text.match(/[^\d+()\-. ]+/g) ?? []) {
		const kept = word.replace(/[/,、。;:・|｜\n\r\t「」【】[\]~〜*#]/g, "").trim();
		if (kept) rests.push(kept);
	}
	const candidates: string[] = [];
	for (const piece of pieces) {
		const digits = piece.replace(/\D/g, "");
		if (digits === "") continue;
		if (digits.length > 11 && !("phone" in fromDigits(digits, piece.includes("+"), null))) {
			const joined = /\s/.test(piece.trim()) ? null : splitJoined(digits);
			candidates.push(...(joined ?? splitBySpace(piece.trim())));
		} else candidates.push(piece);
	}
	for (const candidate of candidates) {
		const digits = candidate.replace(/\D/g, "");
		const one = fromDigits(digits, candidate.includes("+"), options.areaCode ?? null);
		if ("issue" in one) {
			// «電話1: 090-…» の 1 のような端数で、読めた番号を怪しいことにしない
			if (digits.length >= 6 || candidates.length === 1) issue ??= one.issue;
			continue;
		}
		// «+81…» と正しく書いてあるものは、何も直していない
		if (candidate.trim() !== one.phone.e164) for (const fix of one.fixes) fixes.add(fix);
		if (!phones.some((phone) => phone.e164 === one.phone.e164)) phones.push(one.phone);
	}
	if (phones.length === 0 && issue === null && !rests.some((rest) => rest.startsWith("FAX "))) issue = "phone_unknown";
	phones.sort((a, b) => Number(b.isMobile) - Number(a.isMobile));
	return { phones, fixes: [...fixes], issue, rest: rests.join(" ") };
}

/**
 * 書き出し用の «090-0000-0001»。ハイフンが無いと、表計算ソフトが数として読んで先頭の 0 を落とす。
 * 固定電話の正しい区切りは番号計画の表が要るので、`format`（utils/phoneDisplay.ts の formatPhoneForDisplay）を
 * 渡せる所では渡す。渡せない所では 3 桁で区切る（掛ける番号は変わらない）。
 */
export function phoneForExport(e164: string | null, format?: (e164: string) => string | null): string {
	if (!e164) return "";
	const formatted = format?.(e164);
	if (formatted?.includes("-")) return formatted;
	if (!e164.startsWith("+81")) return e164;
	const national = `0${e164.slice(3)}`;
	if (national.length === 11) return `${national.slice(0, 3)}-${national.slice(3, 7)}-${national.slice(7)}`;
	if (/^0(?:120|570)/.test(national)) return `${national.slice(0, 4)}-${national.slice(4, 7)}-${national.slice(7)}`;
	if (/^0[36]/.test(national)) return `${national.slice(0, 2)}-${national.slice(2, 6)}-${national.slice(6)}`;
	return `${national.slice(0, 3)}-${national.slice(3, 6)}-${national.slice(6)}`;
}
