/**
 * #2194 聞き取った文を、読み取れる形にそろえる。
 *
 * 【設計】
 * - 音声認識は同じ言葉を «七時» «7時» «しちじ» «７ 時» と書き分ける。読み取りの規則が書き方の数だけ
 *   増えないよう、先に «ひらがな・算用数字» の 1 つの形へ直す。
 * - 名前は漢数字を直す前の文から取る（«三浦» «五十嵐» が «3浦» «50嵐» になる）。だから 2 つ持つ。
 * - 数字へ直すのは、後ろに «時・日・人» などの数え方が付くときだけ。«に» «ご» «し» «く» は
 *   助詞や敬語でもあるので、かなの数は数え方なしでは直さない。
 * - 後読みの正規表現（`(?<=`）は使わない。古い Safari では、このファイルを読んだ時点で画面が落ちる。
 */

export type SpeechText = {
	/** 全角・半角と空白だけをそろえた文 */
	raw: string;
	/** ひらがな・算用数字にそろえた文 */
	plain: string;
};

export type Span = { start: number; end: number };

/** カタカナ → ひらがな。長音記号（ー）は残す */
export function toHiragana(text: string): string {
	return text.replace(/[\u30a1-\u30f6]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));
}

/** ひらがな → カタカナ */
export function toKatakana(text: string): string {
	return text.replace(/[\u3041-\u3096]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0x60));
}

/** 店が登録した名前（席・コース）と客の言葉を比べるときの形 */
export function foldName(text: string): string {
	return toHiragana(text.normalize("NFKC").toLowerCase())
		.replace(/[\s・、。,.!?！？「」『』()（）-]/g, "")
		.replace(/([ぁ-ん])ー/g, "$1");
}

const KANJI_DIGITS = "〇零一二三四五六七八九";
const kanjiDigit = (c: string) => (c === "〇" ? 0 : KANJI_DIGITS.indexOf(c) - 1);

/** «二十三» → 23、«二〇二七» → 2027 */
function kanjiToNumber(text: string): number {
	if (!/[十百]/.test(text)) return Number([...text].map(kanjiDigit).join(""));
	let total = 0;
	let unit = 0;
	for (const c of text) {
		if (c === "百") {
			total += (unit || 1) * 100;
			unit = 0;
		} else if (c === "十") {
			total += (unit || 1) * 10;
			unit = 0;
		} else {
			unit = unit * 10 + kanjiDigit(c);
		}
	}
	return total + unit;
}

const KANJI_NUMBER = `[${KANJI_DIGITS}十百]+`;
/** 数え方。これが後ろに付く数だけを直す */
const COUNTER = "(?:か月|週間?|時間?|分|月|日|人|名|品|年|歳|円|番|つ|回|組|卓|件|:|/)";

function convertKanjiNumbers(text: string): string {
	return (
		text
			// «四、五人»«二三人»（2〜3 人）は幅のある人数。«23人» にしない
			.replace(new RegExp(`(${KANJI_NUMBER})([、,~〜-]|から|か)(${KANJI_NUMBER})(?=人|名)`, "g"), (_, a, sep, b) => {
				return `${kanjiToNumber(a)}${sep}${kanjiToNumber(b)}`;
			})
			.replace(/([一二三四五六七八])([二三四五六七八九])(?=人|名)/g, (all, a, b) =>
				kanjiDigit(b) === kanjiDigit(a) + 1 ? `${kanjiDigit(a)}、${kanjiDigit(b)}` : all,
			)
			// «第二土曜» には数え方が付かない。«第三日曜» を «3 日» と読まないよう、先に直す
			.replace(/第([一二三四五])/g, (_, n) => `第${kanjiDigit(n)}`)
			.replace(new RegExp(`${KANJI_NUMBER}(?=${COUNTER})`, "g"), (m) => String(kanjiToNumber(m)))
			// 数え方の無い 3 桁以上の並びは、番号を読み上げている
			.replace(new RegExp(`[${KANJI_DIGITS}]{3,}`, "g"), (m) => String([...m].map(kanjiDigit).join("")))
	);
}

const KANA_UNITS: Readonly<Record<string, number>> = {
	いち: 1,
	いっ: 1,
	に: 2,
	さん: 3,
	よん: 4,
	よ: 4,
	し: 4,
	ご: 5,
	ろく: 6,
	ろっ: 6,
	なな: 7,
	しち: 7,
	はち: 8,
	はっ: 8,
	きゅう: 9,
	く: 9,
};
const KANA_UNIT = "いち|いっ|に|さん|よん|よ|し|ご|ろく|ろっ|なな|しち|はち|はっ|きゅう|く";

function kanaToNumber(text: string): number {
	const m = /^(.*?)じゅ[うっ](.*)$/.exec(text);
	if (!m) return KANA_UNITS[text] ?? NaN;
	return (m[1] ? KANA_UNITS[m[1]] : 1) * 10 + (m[2] ? KANA_UNITS[m[2]] : 0);
}

const KANA_COUNTERS: readonly (readonly [string, string])[] = [
	["じかん", "時間"],
	// «後日» «くじら» «じゃ» は別の言葉の途中
	["じ(?![ゃゅょつら])", "時"],
	["がつ", "月"],
	["かげつ", "か月"],
	["しゅうかん", "週間"],
	["にち", "日"],
	["にん", "人"],
	["めい(?!わ)", "名"],
	["ふん|ぷん", "分"],
	["ひん|しな", "品"],
];
const KANA_DAYS: Readonly<Record<string, number>> = {
	ついたち: 1,
	ふつか: 2,
	みっか: 3,
	よっか: 4,
	いつか: 5,
	むいか: 6,
	なのか: 7,
	なぬか: 7,
	ようか: 8,
	ここのか: 9,
	とおか: 10,
	とうか: 10,
	はつか: 20,
};

function convertKanaNumbers(text: string): string {
	// «土曜日にじゅうじ» は «土曜日に 10 時»。«に» を数の頭と読むと 20 時になる
	let t = text.replace(/(曜日?|日|び)に(?=じゅう(?:いち|に)?じ)/g, "$1に、");
	for (const [kana, kanji] of KANA_COUNTERS) {
		const number = `(?:(?:に|さん|よん|ご)?じゅ[うっ](?:${KANA_UNIT})?|${KANA_UNIT})`;
		t = t.replace(new RegExp(`(${number})(?:${kana})`, "g"), (all, n: string) => {
			if ((n === "し" && kanji !== "月") || (n === "よ" && kanji !== "時" && kanji !== "人")) return all;
			const value = kanaToNumber(n);
			return Number.isNaN(value) ? all : `${value}${kanji}`;
		});
	}
	t = t.replace(
		/だい(いち|に|さん|よん|ご)(?=(?:の)?[日月火水木金土]曜|(?:の)?(?:げつ|か|すい|もく|きん|ど|にち)よう)/g,
		(_, n: string) => `第${KANA_UNITS[n]}`,
	);
	// «予約しようか»«なのか» は日付ではない。月・の・区切りの後か、文の頭だけを日とみなす
	t = t.replace(
		/(^|[月のはがと、。,\s]|じゃなくて|ではなくて|いや)(じゅう|にじゅう)?(ついたち|ふつか|みっか|よっか|いつか|むいか|なのか|なぬか|ようか|ここのか|とおか|とうか|はつか)(?![んー])/g,
		(all, head: string, tens: string | undefined, day: string) => {
			if (tens && day !== "よっか") return all;
			return `${head}${(tens === "にじゅう" ? 20 : tens ? 10 : 0) + KANA_DAYS[day]}日`;
		},
	);
	return t
		.replace(/ひとり(?!で(?:に|き))/g, "1人")
		.replace(/ふたり/g, "2人")
		.replace(/(\d時)はん(?!ぶん)/g, "$1半");
}

/** 意味の無いつなぎの言葉。返事の «ええ» は残す */
const FILLERS =
	/(?:えーっと|えーと|えっとー?|ええと|えとー?|あのー|あのう|そのー|うー+ん+|んー+|えー+(?!え)|あー+|まあ)、?/g;

export function readSpeech(input: string): SpeechText {
	const nfkc = input
		.normalize("NFKC")
		.replace(/[〜～]/g, "~")
		.replace(/[‐‑–—−]/g, "-")
		.trim();
	const raw = nfkc
		// 桁の間の空白は区切り（«4 5人» は 4〜5 人、«090 1234» は番号の切れ目）
		.replace(/(\d)\s+(?=\d)/g, "$1、")
		.replace(/([^a-zA-Z])\s+|\s+(?=[^a-zA-Z])/g, (_, before: string | undefined) => before ?? "");
	let plain = toHiragana(raw.toLowerCase())
		.replace(/(\d|[一二三四五六七八九十半])[ゖかゕけ箇個ヶ]月/g, "$1か月")
		.replace(/(^|、|。)あの、/g, "$1");
	plain = plain.replace(FILLERS, "");
	plain = convertKanaNumbers(convertKanjiNumbers(plain));
	// 番号の読み上げの «ゼロが 4 つ»
	plain = plain.replace(/(ぜろ|れい|まる|0)が?(2|3|4|ふた|みっ|よっ)つ/g, (_, _zero, times: string) =>
		"0".repeat({ ふた: 2, みっ: 3, よっ: 4 }[times] ?? Number(times)),
	);
	return { raw, plain };
}

const DIGIT_WORDS: Readonly<Record<string, string>> = {
	ぜろ: "0",
	れい: "0",
	零: "0",
	まる: "0",
	丸: "0",
	おー: "0",
	いち: "1",
	に: "2",
	にー: "2",
	にい: "2",
	さん: "3",
	よん: "4",
	よー: "4",
	し: "4",
	ご: "5",
	ごー: "5",
	ごお: "5",
	ろく: "6",
	なな: "7",
	しち: "7",
	はち: "8",
	きゅう: "9",
	きゅー: "9",
	く: "9",
};
const DIGIT_WORD = Object.keys(DIGIT_WORDS)
	.sort((a, b) => b.length - a.length)
	.join("|");
const DIGIT_TOKEN = `(?:\\d|[〇一二三四五六七八九]|${DIGIT_WORD})`;
/** «5678 に変えて» の «に»。数字のすぐ後ろの 1 文字は、2 ではなく助詞 */
const PARTICLE = new RegExp(
	`([\\d〇一二三四五六七八九])(${Object.keys(DIGIT_WORDS)
		.filter((word) => word.length === 1)
		.join("|")})`,
	"g",
);
const DIGIT_GAP = "(?:の|-|・|、|,|\\.|\\s|\\(|\\))*";

export type DigitRun = Span & { digits: string };

/**
 * 番号の読み上げ。«ぜろきゅうぜろの、いちにー…» «まる» まじりも読む。
 * minLength より短い並びは返さない（«に» «ご» «し» の 1 文字を番号と読まないため）
 */
export function digitRuns(plain: string, minLength: number): DigitRun[] {
	const runs: DigitRun[] = [];
	const pattern = new RegExp(`${DIGIT_TOKEN}(?:${DIGIT_GAP}${DIGIT_TOKEN})*`, "g");
	for (const m of plain.replace(PARTICLE, "$1\u0000").matchAll(pattern)) {
		const digits = [...m[0].matchAll(new RegExp(DIGIT_TOKEN, "g"))]
			.map(([token]) => {
				if (/^\d$/.test(token)) return token;
				return KANJI_DIGITS.includes(token) ? String(kanjiDigit(token)) : DIGIT_WORDS[token];
			})
			.join("");
		if (digits.length >= minLength) runs.push({ digits, start: m.index!, end: m.index! + m[0].length });
	}
	return runs;
}

/** 範囲を同じ長さの区切りで塗りつぶす。取り出し終えた部分を、次の読み取りに見せないため */
export function blank(text: string, spans: readonly Span[]): string {
	let out = text;
	for (const { start, end } of spans) out = out.slice(0, start) + "、".repeat(end - start) + out.slice(end);
	return out;
}

/** 言い直しの合図。これより前の値を捨ててよい、はっきりした言葉だけを入れる */
const CORRECTION =
	/いや|いえ|やっぱり?|やはり|じゃなくて|ではなくて?|でなくて|じゃない|違(?:う|い|って|った)|ちが(?:う|い|って|った)|間違え|まちがえ|訂正|[、。]ちゃう/g;
/**
 * 直後に付くと、その値を打ち消す言葉。
 * «7 時で結構です» は承諾なので、«結構» は «は・も» の後だけを断りとみなす。
 */
const NEGATION =
	/^(?:の(?:方|ほう))?(?:の|は|が|を|も|に|だと|で|って|、)?(?:もう|全然|ぜんぜん)?(?:ちょっと|少し|すこし)?(?:じゃな(?:く|い)|ではな(?:く|い)|でな(?:く|い)|以外|だめ|駄目|無理|むり|難し|むずかし|厳し|きびし|都合が悪|行けな|いけな|伺えな|やめ|嫌|いや|避け|さけ|不要|ng|(?:要|い)りません|(?:要|い)らない|な(?:し|くて)(?:で|に)?(?:いい|大丈夫|お願い|です|[、。.]|$))/;
const SOFT_NEGATION = /^(?:は|も)(?:もう)?(?:結構|けっこう|(?:ちょっと|少し)(?:[、。.]|$|です|なの|なん|ね))/;

/** «9 日がだめなら 10 日»«7 時は難しいですか» は、まだ断っていない */
const STILL_WANTED =
	/^(?:い|く)?(?:なら|だったら|でしたら|だと|であれば|ければ|の場合|(?:です|でしょう|そうです|ます|ません)?か(?!ら))/;

/** その値を «それではない» と言っているか。after は値のすぐ後ろの文 */
export function isRefused(after: string): boolean {
	const m = NEGATION.exec(after);
	if (m) return /以外|な[くい]$/.test(m[0]) || !STILL_WANTED.test(after.slice(m[0].length));
	return SOFT_NEGATION.test(after);
}

/** «7 時を 8 時に»«7 時から 8 時へ変更»。前の値は «元の値» で、希望は後ろ */
const REPLACED = /^(?:の(?:予約|ところ|分|ぶん|方|ほう))?(?:を|から|だったの(?:を|が))/;
const REPLACING = /^(?:くらい|ぐらい|ごろ|頃)?(?:に|へ)/;
const CHANGE_WORD = /変|ずら|移|して|したい|できま|お願い|おねがい|増|減|ふえ|ふや|へら|へり|なり|なっ/;

/** 数字だけの返事の終わり方。«4、5 人»«7、8 時» の 4 や 7 は次の数と組なので、そこで切らない */
export const ENDS_BARE = "$|[、。](?!\\d)|です|で(?:お願い)?|にお願い";

export type Mention<T> = Span & { value: T };

/**
 * 同じ項目を何度も言ったとき、残す値を決める。
 *
 * 【設計】«9日、いや10日» のように合図があるときだけ後ろを取る。合図が無い «9日、10日» は
 * どちらか決めずに両方返し、聞き返す。
 */
export function settle<M extends Mention<unknown>>(
	plain: string,
	mentions: readonly M[],
	isSame: (a: M["value"], b: M["value"]) => boolean,
): { values: M["value"][]; kept: M[]; spans: Span[]; wasCorrected: boolean } {
	const spans = mentions.map(({ start, end }) => ({ start, end }));
	const isReplaced = (m: M, index: number) => {
		const next = mentions[index + 1];
		return (
			next !== undefined &&
			REPLACED.test(plain.slice(m.end)) &&
			REPLACING.test(plain.slice(next.end)) &&
			CHANGE_WORD.test(plain.slice(next.end, next.end + 12))
		);
	};
	const kept = mentions.filter((m, i) => !isRefused(plain.slice(m.end, m.end + 24)) && !isReplaced(m, i));
	const isNegated = kept.length < mentions.length;
	let lastCorrection = -1;
	for (const m of plain.matchAll(CORRECTION)) {
		// 後ろに値が続く合図だけを数える（«10日、違います» は言い直しの途中）
		if (kept.some((k) => k.start >= m.index! + m[0].length)) lastCorrection = m.index!;
	}
	const after = kept.filter((m) => m.start > lastCorrection);
	const values: M["value"][] = [];
	for (const m of after) if (!values.some((v) => isSame(v, m.value))) values.push(m.value);
	return { values, kept: after, spans, wasCorrected: isNegated || after.length < kept.length };
}
