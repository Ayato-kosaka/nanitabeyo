/**
 * #2194 取り込みの名前・読み・メール。
 *
 * 【設計】
 * - 名前の漢字は 1 字も変えない。直すのは幅・空白・敬称・書き添えだけ。
 * - 姓と名の間に空白が無い名前を、勝手に割って保存しない（«長谷川一» は 3-1 か 2-2 か分からない）。
 *   splitPersonName は割り方と «確かか» を返し、確かでないものは画面の下書きにだけ使う。
 */
import type { NoteCode } from "./notes";
import { collapseSpaces, foldWidth, isBlankWord, kanaKey, MAX_VALUE_LENGTH, nameKey, nfkc, toKatakana } from "./text";

export type NameResult = {
	name: string | null;
	kana: string | null;
	company: string | null;
	/** 括弧の中に書いてあったこと。メモへ移す */
	rest: string;
	fixes: readonly NoteCode[];
	issue: NoteCode | null;
};

const COMPANY_WORDS =
	"株式会社|有限会社|合同会社|合資会社|合名会社|一般社団法人|一般財団法人|公益社団法人|公益財団法人|社団法人|財団法人|医療法人|学校法人|社会福祉法人|宗教法人|税理士法人|弁護士法人|㈱|㈲|\\(株\\)|\\(有\\)|\\(同\\)|\\(医\\)";
const COMPANY = new RegExp(COMPANY_WORDS);
/** «株式会社見本 山田花子»: 会社の名前のあとに空白があって、人の名前が続く */
const COMPANY_THEN_PERSON = new RegExp(
	`^((?:(?:${COMPANY_WORDS})\\s*\\S+)|(?:\\S+?\\s*(?:${COMPANY_WORDS})))\\s+(\\S.*)$`,
);
const TEST_NAMES = /^(?:テスト|てすと|test|dummy|ダミー|サンプル|sample|aaa+|あああ+|ああ|xxx+)\d*$/i;
const KANA_ONLY = /^[\u3041-\u3096\u309d\u309e\u30a1-\u30fa\u30fc-\u30fe\s・=＝.]+$/;

/** «見本様 2名» «見本様ご家族» «見本 御一行様» «見本 他3名»。後ろの言葉はメモへ移す */
const PARTY_SUFFIX = /^(\D.*?)\s*([ご御](?:一行|家族|夫妻|夫婦).*|(?:他|ほか)\s*\d.*|\d+\s*(?:名|人).*)$/;

/**
 * 敬称を外す。**外した残りが、かな 1 字になるものは名前の一部**（«アサマ» «カサマ» «みさん»）。
 * `鵜殿` のように名字の一部でありうる «殿» は、空白の後ろか 4 字目以降だけ
 */
function stripHonorific(name: string): string {
	const stripped = name
		.replace(/^(?:mr|mrs|ms|miss)\.?\s+/i, "")
		.replace(/\s*(?:様方|様|御中)\s*$/, "")
		.replace(/(\S*)(\s*)(?:さま|サマ|さん)\s*$/, (all: string, left: string) =>
			/^[\u3041-\u3096\u30a1-\u30fa]$/.test(left) ? all : left,
		)
		.replace(/^(.{3,}|.*\s)殿\s*$/, "$1");
	return stripped.trim() === "" ? name : stripped.trim();
}

export function parseName(raw: string): NameResult {
	const result = { name: null, kana: null, company: null, rest: "", fixes: [], issue: null } satisfies NameResult;
	let text = collapseSpaces(foldWidth(raw));
	if (isBlankWord(text)) return result;
	// 文が入った欄。名前として直さずに返す（保存する側が切り、切ったことを店に知らせる）
	if (text.length > MAX_VALUE_LENGTH) return { ...result, name: text };
	const fixes: NoteCode[] = [];
	let kana: string | null = null;
	let company: string | null = null;
	const rests: string[] = [];

	// «見本 花子（ミホン ハナコ）» と «見本花子(常連)»。法人の (株) は括弧として扱わない
	const guarded = text.replace(/\((株|有|同|医)\)/g, "⟦$1⟧");
	const outside = guarded
		.replace(/[([【［「](.*?)[)\]】］」]/g, (_, inner: string) => {
			const content = inner.trim();
			if (content && KANA_ONLY.test(content) && kana === null && !KANA_ONLY.test(guarded.replace(/[([【].*/, "")))
				kana = content;
			else if (content) rests.push(content);
			return " ";
		})
		.replace(/⟦(.)⟧/g, "($1)");
	const slash = /^([^/／|｜]+?)\s*[/／|｜]\s*([^/／|｜]+)$/.exec(outside);
	if (slash && KANA_ONLY.test(slash[2]) && !KANA_ONLY.test(slash[1]) && kana === null) {
		kana = slash[2].trim();
		text = collapseSpaces(slash[1]);
	} else {
		const kept = collapseSpaces(outside);
		if (kept === "") rests.length = 0;
		else text = kept;
	}
	const party = PARTY_SUFFIX.exec(text);
	if (party) {
		text = party[1];
		rests.push(party[2]);
	}
	if (kana !== null) fixes.push("name_kana_split");
	if (rests.length > 0) fixes.push("name_note_moved");

	const withoutHonorific = stripHonorific(text);
	const plainKana = kana === null ? null : stripHonorific(kana);
	if (withoutHonorific !== text) {
		fixes.push("name_honorific_removed");
		text = withoutHonorific;
	}
	const both = COMPANY.test(text) ? COMPANY_THEN_PERSON.exec(text) : null;
	if (both) {
		company = both[1].trim();
		text = both[2].trim();
		fixes.push("name_company_split");
	}
	let issue: NoteCode | null = null;
	if (TEST_NAMES.test(text)) issue = "name_test";
	// 表計算ソフトが古い文字コードで保存すると、表せない漢字が ? になる
	else if (/[?？\ufffd〓]/.test(text)) issue = "name_broken";
	return { name: text, kana: plainKana, company, rest: rests.join(" "), fixes, issue };
}

export type KanaResult = { kana: string | null; isChanged: boolean; issue: NoteCode | null };

/** 読みはカタカナにそろえる。ひらがな・半角・敬称つきで来る */
export function parseKana(raw: string): KanaResult {
	const folded = collapseSpaces(foldWidth(raw));
	if (isBlankWord(folded)) return { kana: null, isChanged: false, issue: null };
	if (folded.length > MAX_VALUE_LENGTH) return { kana: folded, isChanged: false, issue: "kana_not_kana" };
	const kana = stripHonorific(
		toKatakana(stripHonorific(folded)).replace(/([\u30a1-\u30fa])[-‐−–—―](?=[\u30a1-\u30fa]|\s|$)/g, "$1ー"),
	);
	const isKana = KANA_ONLY.test(kana);
	// 英字の読みは外国の客の名前なのでそのまま。漢字が入っていれば、名前の列と取り違えている
	const hasKanji = /[\u4e00-\u9fff]/.test(kana);
	return { kana, isChanged: kana !== raw.trim(), issue: !isKana && hasKanji ? "kana_not_kana" : null };
}

export type SplitName = {
	last: string;
	first: string;
	/** sure = 空白があった / likely = 漢字とかなの境目 / guess = 字数からの当て推量 */
	certainty: "sure" | "likely" | "guess";
};

/** 姓と名に割る。割れないときは null */
export function splitPersonName(name: string): SplitName | null {
	const text = collapseSpaces(foldWidth(name));
	const spaced = /^(\S+)\s+(\S.*)$/.exec(text);
	if (spaced) return { last: spaced[1], first: spaced[2], certainty: "sure" };
	const boundary = /^([\u4e00-\u9fff々〆ヶ]{1,4})([\u3041-\u3096\u30a1-\u30fc]{2,})$/.exec(text);
	if (boundary) return { last: boundary[1], first: boundary[2], certainty: "likely" };
	if (!/^[\u3400-\u9fff\uf900-\ufaff々〆ヶ]+$/.test(text)) return null;
	const chars = [...text];
	if (chars.length < 2 || chars.length > 6) return null;
	const at = chars.length === 2 ? 1 : chars.length >= 5 ? 3 : 2;
	return { last: chars.slice(0, at).join(""), first: chars.slice(at).join(""), certainty: "guess" };
}

export type PersonNames = { name: string | null; nameKana: string | null };

type Written = { key: string; raw: string | null };

/**
 * 名字だけの記録（«見本» と «見本 花子»）を同じ人とみなせるか。
 * **«前が同じ» だけでは、姉妹（«見本愛» と «見本愛子»）が 1 人になる。** 短い方が名字だけだと
 * 言えるときだけ同じにし、言えないものは店に選んでもらう
 */
function isPrefixName(a: Written, b: Written): boolean {
	const [short, long] = a.key.length <= b.key.length ? [a, b] : [b, a];
	if (!long.key.startsWith(short.key)) return false;
	if (short.key.length === long.key.length) return true;
	const isSpaced = (text: string | null) => /\S\s+\S/.test(foldWidth(text ?? "").trim());
	// 短い方に空白があれば、それで姓と名がそろっている
	if (isSpaced(short.raw)) return false;
	const split = long.raw ? splitPersonName(long.raw) : null;
	if (split?.certainty === "sure")
		return nameKey(split.last) === short.key || kanaKey(split.last) === kanaKey(short.key);
	if (/^[\u30a1-\u30fc]+$/.test(toKatakana(long.key)))
		return short.key.length >= 2 && short.key.length <= 4 && long.key.length - short.key.length >= 2;
	return /^[\u3400-\u9fff々〆ヶ]{2}$/.test(short.key) && [...long.key].length >= 4;
}

/** 読みは同じでも、名の漢字が違う。読みの欄に名字だけが入っていると、家族がみな同じ読みになる */
function isFamilyKana(a: PersonKeys, b: PersonKeys): boolean {
	const [left, right] = [splitPersonName(a.name ?? ""), splitPersonName(b.name ?? "")];
	if (left?.certainty !== "sure" || right?.certainty !== "sure") return false;
	const hasGivenKana = [a, b].every(({ nameKana }) => /\S\s+\S/.test(nameKana ?? ""));
	return !hasGivenKana && nameKey(left.last) === nameKey(right.last) && nameKey(left.first) !== nameKey(right.first);
}

/** 比べるための下ごしらえ。何万人と比べるときに、同じ名前を何度も直さない */
export type PersonKeys = PersonNames & {
	nameKey: string;
	kanaKey: string;
	/** 名前の欄がかなだけのとき */ nameAsKana: string;
};

export const personKeys = ({ name, nameKana }: PersonNames): PersonKeys => ({
	name,
	nameKana,
	nameKey: nameKey(name),
	kanaKey: kanaKey(nameKana),
	nameAsKana: KANA_ONLY.test(foldWidth(name ?? "")) ? kanaKey(name) : "",
});

/**
 * 電話が同じ 2 つの記録を、同じ人とみなしてよい名前か。
 *
 * 漢字どうし・かなどうし・漢字とかなを比べ、どれか 1 つで重なれば同じとする。名前が無い記録は
 * 否定する材料が無いので同じとする。«見本 太郎» と «見本 花子» は家族なので同じにしない。
 */
export function isSamePersonKeys(a: PersonKeys, b: PersonKeys): boolean {
	const hasBothKana = a.kanaKey !== "" && b.kanaKey !== "";
	if (a.nameKey === "" || b.nameKey === "") return !hasBothKana || a.kanaKey === b.kanaKey;
	if (isPrefixName({ key: a.nameKey, raw: a.name }, { key: b.nameKey, raw: b.name })) return true;
	if (hasBothKana && a.kanaKey === b.kanaKey) return !isFamilyKana(a, b);
	// 片方が名前の欄にかなで入れている（«ミホン» と «見本 花子 / ミホン ハナコ»）
	const isCross = (left: Written, right: Written) => left.key !== "" && right.key !== "" && isPrefixName(left, right);
	const [aName, bName] = [
		{ key: a.nameAsKana, raw: a.name },
		{ key: b.nameAsKana, raw: b.name },
	];
	return (
		isCross(aName, { key: b.kanaKey, raw: b.nameKana }) ||
		isCross(bName, { key: a.kanaKey, raw: a.nameKana }) ||
		isCross(aName, bName)
	);
}

export const areSamePerson = (a: PersonNames, b: PersonNames) => isSamePersonKeys(personKeys(a), personKeys(b));

const EMAIL = /^[^\s@,;:<>()"'\\\u0080-\uffff]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/;
/** よくある打ち間違い。直さずに «確かめてください» にする（正しい独自ドメインかもしれない） */
const EMAIL_TYPO =
	/@(?:gmial|gmai|gamil|gmali|gmeil|yaho|yahooo|hotmai|hotmial|iclod|icoud|docomo\.co|ezweb\.co|softbak)\.|\.(?:con|cmo|comm|ne\.jo|co\.jo|co,jp)$|@[^.]+\.(?:c|j|co|ne)$/;

export type EmailResult = { emails: readonly string[]; issue: NoteCode | null };

export function parseEmails(raw: string): EmailResult {
	if (raw.length > MAX_VALUE_LENGTH * 2) return { emails: [], issue: "email_invalid" };
	const text = nfkc(raw)
		.toLowerCase()
		.replace(/mailto:/g, "")
		.trim();
	if (isBlankWord(text)) return { emails: [], issue: null };
	const emails: string[] = [];
	let issue: NoteCode | null = null;
	// «見本 花子 <a@example.com>, 見本 太郎 <b@example.com>»
	const angles = [...text.matchAll(/<([^<>@\s]+@[^<>\s]+)>/g)].map(([, address]) => address);
	for (const piece of angles.length > 0 ? angles : text.split(/[\s;/、|]+|,(?=[^,\s]*@)/)) {
		const email = piece
			// «PC:a@example.com» «携帯a@example.com»
			.replace(/^.*[:\u0080-\uffff](?=[^@]*@)/, "")
			.replace(/^[<("']+|[>)"',.]+$/g, "");
		if (email === "") continue;
		if (!EMAIL.test(email)) {
			// @ の無い端数（«PC:» など）は、読めたアドレスを怪しいことにしない
			if (email.includes("@") || emails.length === 0) issue ??= "email_invalid";
			continue;
		}
		if (EMAIL_TYPO.test(email)) issue ??= "email_suspicious";
		if (!emails.includes(email)) emails.push(email);
	}
	return { emails, issue };
}
