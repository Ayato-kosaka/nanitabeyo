/**
 * #2282 メモの中の氏名。
 *
 * 【設計】
 * - 電話の聞き取り（hearContact.ts）は読みのカタカナへ直すが、メモでは担当者が書いた表記を残す。
 * - «〜様» の前には日付・人数・会社名も続く（«4名鈴木様»«7時半に鈴木様»«見本商事の田中様»）。数え方の付いた数と
 *   日付の言葉までを氏名の外とし、残りが登録のある名字で始まれば、そこからを氏名とする。始まりを決めきれない
 *   ときは «要確認» にする。お客様・お子様などの人の呼び方は氏名にしない。
 * - 敬称も見出しも無いときは、よくある名字に一致した場合だけ候補とし、必ず確認の対象にする。
 */
import { hearName, nameSpan } from "../voice/hearContact";
import { isKnownKanaSurname, readingsOf, surnameAtStart } from "../voice/surnames";
import { readSpeech } from "../voice/text";
import { HONORIFIC, isKnownSurname, NAME_CHAR, type MemoPiece } from "./memoText";
import type { MemoWhy } from "./types";

/**
 * written は文の中で氏名として書かれている部分（敬称・名乗りの言葉を含む）。options は氏名のほかの読み方。
 * why が null なら、書かれている氏名として確か
 */
export type MemoName = {
	name: string;
	options: readonly string[];
	why: Extract<MemoWhy, "guessed_name" | "unclear_name"> | null;
	written: string;
};

/** 敬称が付いても、予約の氏名ではない呼び方 */
const NOT_A_NAME =
	/^(?:大人|本日|今日|明日|お?客|お?子|お?孫|皆|みな|奥|お?連れ|お?母|お?父|お?姉|お?兄|お?嬢|お?爺|お?婆|旦那|だんな|ご?主人|娘|息子|妹|弟|祖父|祖母|妊婦|幼児|高齢者|業者|担当者?|店長|団体|法人|女性|男性|別|他|各|同|神|仏|どなた|どちら|たく|お疲れ|お世話|ご苦労|仕|模|異|有|おかげ|お陰|[一二三四五六七八九十百]*[人名])$/;
const COUNTERS = "名様?|人様?|時半|時間|時|分|日|月|年|回目|歳|才|品|円|個|台|卓|番|p(?:ax)?|pm|am";
/** 氏名の前に続けて書かれる言葉。この後ろからを氏名とみなす。氏名の先頭にもなる言葉（«朝倉»）は、名字の表で見分ける */
const BEFORE_NAME = new RegExp(
	[
		`(?:\\d+|[一二三四五六七八九十百]+)(?:${COUNTERS})`,
		"\\d+[:/]\\d+(?:\\([日月火水木金土]\\))?",
		"[日月火水木金土]曜日?|\\([日月火水木金土]\\)",
		"株式会社|有限会社|合同会社|\\([株有]\\)|会社|商事|商店|工業|銀行|病院|事務所|製作所",
		"部長|課長|社長|係長",
		"新規|常連|代表|予約者?|電話|来店|本日|今日|明日|明後日|昨日|先程|先ほど|今夜|今晩|明晩|今週|来週|再来週|今月|来月|週末|正午",
		"[朝昼夜晩]",
	].join("|"),
	"g",
);
const PARTICLES = /^(?:に|は|で|が|を|と|も|から|より|の|へ)+(?=.{2,})/;
/** «佐藤さんの紹介»«鈴木様のお連れ様»。予約の氏名ではない人 */
const OF_ANOTHER = /^(?:の|から(?:の)?|より)?(?:ご?紹介|お?知り合い|ご?友人|代理|お?隣)/;

const SCRIPTS = [
	"[a-zA-Z][a-zA-Z.'-]*",
	"[ァ-ヶー]{2,16}(?:・[ァ-ヶー]{1,16})*",
	"[一-龥々﨑髙ヶヵノツ]{1,12}",
	"[ぁ-んー]{2,12}",
];
/** 名字と名前を空白で分けた氏名も、1 つの氏名とする */
const LAST_WORD = new RegExp(`(?:${SCRIPTS.map((way) => `(${way})`).join("|")})$`);
const SPACED_NAME = new RegExp(`([${NAME_CHAR}]{1,16}) ([${NAME_CHAR}]{1,8})$`);
const POLITE = new RegExp(`${HONORIFIC}(?![々子式])`, "g");
/** «誕生日仕様»«同様» の «様» は、敬称ではない */
const NOT_POLITE = /[仕模異同多]$/;
/** «鈴木と申します»«鈴木です» */
const INTRODUCED = /と(?:申し(?:ます|ました)|もうします|言います|いいます)/g;

type Found = Omit<MemoName, "written">;

/** 敬称や名乗りの前の文から、氏名の始まりを決める */
function nameAtEnd(before: string): Found | null {
	const spaced = SPACED_NAME.exec(before);
	if (spaced) {
		const first = startOf(spaced[1]);
		if (first === null) return null;
		const name = `${first.name} ${spaced[2]}`;
		// «山本 鈴木様» は、担当者とお客様を続けて書いたものかもしれない
		if (isKnownSurname(spaced[2]) && isKnownSurname(first.name))
			return { name: spaced[2], options: [spaced[2], name], why: "unclear_name" };
		return { name, options: [name], why: /^[a-zA-Z]/.test(name) || isKnownSurname(first.name) ? null : "guessed_name" };
	}
	return startOf(before);
}

function startOf(before: string): Found | null {
	const run = LAST_WORD.exec(before)
		?.slice(1)
		.find((word) => word !== undefined);
	if (run === undefined) return null;
	const runStart = before.length - run.length;
	const boundaries = [...before.matchAll(BEFORE_NAME)].map((m) => ({
		start: m.index!,
		end: m.index! + m[0].length,
		isCount: /^[\d一二三四五六七八九十百(]/.test(m[0]),
	}));
	// 数え方の付いた数の途中から、氏名は始まらない
	const floor = Math.max(
		runStart,
		...boundaries
			.filter(({ start, end, isCount }) => isCount && start <= runStart && end < before.length)
			.map(({ end }) => end),
	);
	const starts = [floor, ...boundaries.map(({ end }) => end).filter((end) => end > floor && end < before.length)];
	const known = starts.map((start) => before.slice(start)).find(isNameLike);
	if (known !== undefined) return { name: known, options: [known], why: null };
	const word = trim(before.slice(starts[starts.length - 1]));
	if (word === null) return null;
	const inner = [...word].map((_, i) => word.slice(i + 1)).find((rest) => rest.length > 1 && isNameLike(rest));
	// «個室鈴木様»。名字の前に、登録の無い言葉が付いている
	if (inner !== undefined) return { name: inner, options: [inner, word], why: "unclear_name" };
	const isAlone = starts.length === 1 && floor === 0;
	const isKanji = /^[一-龥々﨑髙]/.test(word);
	return { name: word, options: [word], why: isKanji && (!isAlone || word.length === 1) ? "unclear_name" : null };
}

/** 登録のある名字だけか、名字の後ろに名前が続く形 */
const isNameLike = (word: string): boolean => {
	if (isKnownSurname(word)) return true;
	const surname = surnameAtStart(word);
	return surname !== null && /^[一-龥々ぁ-んァ-ヶー]{1,4}$/.test(word.slice(surname.length)) && !NOT_A_NAME.test(word);
};

function trim(word: string): string | null {
	let name = word;
	if (/^[ぁ-んー]/.test(name) && !isKnownKanaSurname(name)) name = name.replace(PARTICLES, "");
	if (name === "" || NOT_A_NAME.test(name) || (/^お/.test(name) && !isKnownKanaSurname(name))) return null;
	return name;
}

/** ひらがなの並びは文の一部のことが多い（«いちにーさんよん»）。名字か、それだけで書かれているときに限る */
const isPlainWord = (name: string, before: string) =>
	!/^[ぁ-んー]+$/.test(name) ||
	isKnownSurname(name) ||
	before === name ||
	/\d(?:名|人|時|分|日)様?$/.test(before.slice(0, -name.length));

/** 目印の言葉（敬称・名乗り）の前の氏名 */
function namesBefore(text: string, mark: RegExp): MemoName[] {
	return [...text.matchAll(mark)].flatMap((m) => {
		const before = text.slice(0, m.index!);
		if (NOT_POLITE.test(before) || OF_ANOTHER.test(text.slice(m.index! + m[0].length))) return [];
		const found = nameAtEnd(before.replace(new RegExp(`${HONORIFIC}$`), ""));
		if (found === null || !isPlainWord(found.name, before)) return [];
		return [{ ...found, written: found.name + m[0] }];
	});
}

/** 見出しも敬称も無い «鈴木»«佐藤花子»«スズキ»«山田部長» */
function bareName(words: string): string | null {
	const text = words.replace(/(?:部長|課長|社長|係長|会長|専務|常務|先生)$/, "");
	if (/^[ァ-ヶーぁ-ん]{2,8}$/.test(text)) return isKnownKanaSurname(text) ? text : null;
	const [head, given = ""] = text.split(" ");
	const surname = surnameAtStart(head);
	if (surname === null) return null;
	const rest = head.slice(surname.length) + given;
	return rest === "" || new RegExp(`^[一-龥々ぁ-んァ-ヶー]{1,4}$`).test(rest) ? text : null;
}

/** 数え方の付いた数と日付の言葉で区切った、残りの言葉。«鈴木4名明日19時» → 鈴木 */
const wordsBetween = (text: string): string[] =>
	text
		.split(new RegExp(`(?:${BEFORE_NAME.source})様?|\\d+`))
		.map((word) => word.replace(/^(?:で|に|の|は|、)+|(?:で|に|の|は|、)+$/g, "").trim())
		.filter((word) => word !== "");

/** «お名前:後で連絡» のように、氏名の欄に書かれた、氏名ではない言葉 */
const NOT_WRITTEN_YET =
	/後で|後ほど|あとで|のち|連絡|未定|未確認|不明|確認|聞い|伺|なし|無し|同じ|同上|別途|変更|キャンセル|本人/;

export function memoNames(pieces: readonly MemoPiece[]): MemoName[] {
	const labelled = pieces
		.filter(({ label, text }) => label === "name" && !NOT_WRITTEN_YET.test(text))
		.map(({ text }): MemoName => {
			const polite = namesBefore(text, POLITE)[0];
			if (polite) return { ...polite, why: null, options: [polite.name] };
			const name = text.replace(/(?:です|と申します|で予約)$/, "").trim();
			return { name, options: [name], why: null, written: text };
		})
		.filter(({ name }) => new RegExp(`^[${NAME_CHAR}・ .]{1,40}$`).test(name));
	const others = pieces.filter(({ label }) => label !== "name" && label !== "request");
	const free = others.filter(({ label }) => label === null);
	const polite = free.flatMap(({ text }) => [...namesBefore(text, POLITE), ...namesBefore(text, INTRODUCED)]);
	const certain = unique([...labelled, ...polite]);
	if (certain.length > 0) return certain;
	for (const { text } of free) {
		// «鈴木です»。読みのカタカナが返るので、書かれた表記を元の文から取り直す
		const { raw, plain } = readSpeech(text);
		const heard = hearName({ raw, plain });
		const span = heard && nameSpan(raw, heard.name);
		if (!heard || !span) continue;
		const written = raw.slice(span.start, span.end);
		const name = written.replace(/(?:様|さま|さん)?(?:です|と申します|ともうします|でお願いします)?$/, "");
		// «鈴木で 4 名» の «で» だけでは、名乗っているとは言い切れない
		const isIntroduced = heard.isKnown && written !== name;
		return [{ name, options: [name], why: isIntroduced ? null : "guessed_name", written }];
	}
	const bare = free.flatMap(({ text }) =>
		[bareName(text), ...wordsBetween(text).map(bareName)].filter((name): name is string => name !== null),
	);
	return unique(bare.map((name) => ({ name, options: [name], why: "guessed_name", written: name })));
}

/** 同じ氏名は 1 つにする。確かな書き方があれば、それを残す */
const unique = (names: readonly MemoName[]): MemoName[] => {
	const best = new Map<string, MemoName>();
	for (const name of names) {
		const known = best.get(name.name);
		if (!known || (known.why !== null && name.why === null)) best.set(name.name, name);
	}
	return [...best.values()];
};
