/**
 * #2282 メモの中の氏名。
 *
 * 【設計】
 * - 電話の聞き取り（hearContact.ts）は読みのカタカナへ直すが、メモでは担当者が書いた表記を残す。
 * - «〜様» の前には日付・人数・会社名も続く（«7時半に鈴木様»«見本商事の田中様»）。直前の文字の並びから
 *   氏名だけを取り、お客様・お子様などの人の呼び方は氏名にしない。
 * - 敬称も見出しも無いときは、よくある名字に一致した場合だけ候補とし、必ず確認の対象にする。
 */
import { hearName, nameSpan } from "../voice/hearContact";
import { isKnownKanaSurname, readingsOf, surnameAtStart } from "../voice/surnames";
import { readSpeech } from "../voice/text";
import { HONORIFIC, isKnownSurname, NAME_CHAR, type MemoLine } from "./memoText";

export type MemoName = { name: string; isGuessed: boolean };

/** 敬称が付いても、予約の氏名ではない呼び方 */
const NOT_A_NAME =
	/^(?:お?客|お?子|お?孫|皆|みな|奥|お?連れ|お?母|お?父|お?姉|お?兄|お?嬢|お?爺|お?婆|旦那|だんな|ご?主人|娘|息子|妹|弟|祖父|祖母|妊婦|幼児|高齢者|業者|担当者?|店長|各|同|何|王|神|仏|どなた|どちら|たく|お疲れ|お世話|ご苦労|仕|模|おかげ|お陰|[一二三四五六七八九十百]*[人名])$/;
/** 氏名の前に続けて書かれる言葉。漢字の並びの中で、氏名の始まりを決める */
const BEFORE_NAME =
	/^.*(?:株式会社|有限会社|合同会社|\(株\)|\(有\)|会社|商事|商店|工業|銀行|病院|事務所|製作所|曜日?|新規|常連|代表|予約者?|電話|来店|本日|今日|明日|昨日|先程|先ほど|部長|課長|社長|[\d一二三四五六七八九十]+(?:人|名|時|日|分|半|月|回目))(?=.)/;
const PARTICLES = /^(?:に|は|で|が|を|と|も|から|より|の|へ)+(?=.{2,})/;

const LAST_WORD = new RegExp(
	[
		// 名字と名前を空白で分けた氏名
		`[${NAME_CHAR}]{1,8} [${NAME_CHAR}]{1,8}`,
		"[a-zA-Z][a-zA-Z.'-]*",
		"[ァ-ヶー]{2,16}(?:・[ァ-ヶー]{1,16})*",
		"[一-龥々﨑髙ヶ]{1,12}",
		"[ぁ-んー]{2,12}",
	]
		.map((way) => `(${way})${HONORIFIC}(?![々子式])`)
		.join("|"),
	"g",
);

function trimName(word: string): string | null {
	let name = word.replace(BEFORE_NAME, "").trim();
	if (/^[ぁ-んー]/.test(name) && !isKnownKanaSurname(name)) name = name.replace(PARTICLES, "");
	if (name === "" || NOT_A_NAME.test(name) || (/^お/.test(name) && !isKnownKanaSurname(name))) return null;
	// 漢字 1 字は、名字として登録があるものだけ（«奥様»«母様» の仲間を氏名にしない）
	if (/^[一-龥]$/.test(name) && readingsOf(name).length === 0) return null;
	return name;
}

/** ひらがなの並びは文の一部のことが多い（«いちにーさんよん»）。名字か、それだけで書かれているときに限る */
const isPlainWord = (name: string, text: string) =>
	!/^[ぁ-んー]+$/.test(name) || isKnownSurname(name) || new RegExp(`^${name}${HONORIFIC}$`).test(text);

/** «鈴木様»«スズキ様»«鈴木 太郎 様»«Smith様» */
function politeNames(text: string): string[] {
	return [...text.matchAll(LAST_WORD)]
		.map((m) => trimName(m.slice(1).find((word) => word !== undefined) ?? ""))
		.filter((name): name is string => name !== null && isPlainWord(name, text));
}

/** 見出しも敬称も無い «鈴木»«佐藤花子»«スズキ» */
function bareName(text: string): string | null {
	if (/^[ァ-ヶーぁ-ん]{2,8}$/.test(text)) return isKnownKanaSurname(text) ? text : null;
	const [head, given = ""] = text.split(" ");
	const surname = surnameAtStart(head);
	if (surname === null) return null;
	const rest = head.slice(surname.length) + given;
	return rest === "" || new RegExp(`^[一-龥々ぁ-んァ-ヶー]{1,4}$`).test(rest) ? text : null;
}

export function memoNames(lines: readonly MemoLine[]): MemoName[] {
	const pieces = lines
		.flatMap((line) => line.pieces)
		.filter(({ label }) => label !== "note" && label !== "request" && label !== "allergy");
	const labelled = pieces
		.filter(({ label }) => label === "name")
		.map(({ text }) => politeNames(text)[0] ?? text.replace(/(?:です|と申します|で予約)$/, "").trim())
		.filter((name) => new RegExp(`^[${NAME_CHAR}・ .]{1,40}$`).test(name));
	if (labelled.length > 0) return unique(labelled).map((name) => ({ name, isGuessed: false }));
	const polite = unique(pieces.flatMap(({ text }) => politeNames(text)));
	if (polite.length > 0) {
		return polite.map((name) => ({
			name,
			isGuessed: /^[^a-zA-Z]+ /.test(name) && !isKnownSurname(name.split(" ")[0]),
		}));
	}
	for (const { text } of pieces) {
		// «鈴木と申します»«鈴木です»。読みのカタカナが返るので、書かれた表記を元の文から取り直す
		const { raw, plain } = readSpeech(text);
		const heard = hearName({ raw, plain });
		const span = heard && nameSpan(raw, heard.name);
		if (!heard || !span) continue;
		const written = raw
			.slice(span.start, span.end)
			.replace(/(?:様|さま|さん)?(?:です|と申します|ともうします|でお願いします)?$/, "");
		return [{ name: written, isGuessed: !heard.isKnown }];
	}
	const bare = unique(pieces.map(({ text }) => bareName(text)).filter((name): name is string => name !== null));
	return bare.map((name) => ({ name, isGuessed: true }));
}

const unique = (names: readonly string[]) => [...new Set(names)];
