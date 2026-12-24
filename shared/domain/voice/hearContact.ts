/**
 * #2194 電話番号と名前を聞き取る。
 *
 * 【設計】
 * - 番号は桁数と先頭を必ず確かめる。足りない番号を «たぶんこう» と補わない（店が掛け直せなくなる）。
 * - 名前は聞き取りに失敗しても予約を止めない。番号で探せるので、2 回だめなら先へ進む。
 * - 名前を聞いた直後でも、客は «やっぱり日曜にしてください»«駐車場はありますか» と言う。返事を丸ごと
 *   名前にせず、**句ごとに** 見て、文の形をしているもの（«〜してください»«〜ますか»）は名前にしない。
 */
import type { Heard } from "./hearDate";
import { isKnownKanaSurname, isSameSurname, readingsOf, surnameAtStart } from "./surnames";
import { digitRuns, isRefused, settle, toHiragana, toKatakana, type Span, type SpeechText } from "./text";

export type PhoneWhy = "too_short" | "too_long" | "bad_prefix";

/** 国内の番号（0 から）→ E.164。使えない番号は理由を返す */
export function checkJapanesePhone(digits: string): { ok: true; e164: string } | { ok: false; why: PhoneWhy } {
	if (!/^0[1-9]/.test(digits)) return { ok: false, why: "bad_prefix" };
	// 携帯・IP 電話は 11 桁、固定は 10 桁、着信課金の 0800 は 11 桁
	const length = /^0[5-9]0/.test(digits) || digits.startsWith("0800") ? 11 : 10;
	if (digits.length < length) return { ok: false, why: "too_short" };
	if (digits.length > length) return { ok: false, why: "too_long" };
	return { ok: true, e164: `+81${digits.slice(1)}` };
}

export const lastFour = (e164: string): string => e164.slice(-4);

/** E.164 → 読み上げる桁。日本の番号は 0 から */
export function spokenDigits(e164: string): string {
	return e164.startsWith("+81") ? `0${e164.slice(3)}` : e164.replace(/^\+/, "");
}

/** «この番号で»。発信者の番号を使ってよいという返事 */
export function saysCallerNumber({ plain }: SpeechText): boolean {
	const m = /(?:この|いまの|今の|かけてる|かけている|掛けている|おかけの|こちらの)(?:電話|携帯|番号)+/.exec(plain);
	// «この番号じゃなくて、家のほうに»
	return m !== null && !isRefused(plain.slice(m.index + m[0].length));
}

export function hearPhone(text: SpeechText, options: { isAsked?: boolean } = {}): Heard<string, PhoneWhy> {
	// 聞いていないときは、番号らしい長さの並びだけを見る（«に»«ご»«し» を桁と読まないため）
	const runs = digitRuns(text.plain, options.isAsked ? 5 : 9)
		.map((run) => {
			const isCountryCode = text.plain[run.start - 1] === "+" && run.digits.startsWith("81");
			return { ...run, value: isCountryCode ? `0${run.digits.slice(2).replace(/^0/, "")}` : run.digits };
		})
		// 日付や時刻が続いた並び（«1、9、7»）を番号にしない
		.filter((run) => options.isAsked || run.value.startsWith("0"));
	if (runs.length === 0) return { kind: "none" };
	const { values, spans, wasCorrected } = settle(text.plain, runs, (a, b) => a === b);
	// 番号を 2 つ言ったら、後で言い直したほう。どのみち復唱して確かめる
	const digits = values[values.length - 1] ?? runs[runs.length - 1].value;
	const checked = checkJapanesePhone(digits);
	if (!checked.ok) return { kind: "invalid", why: checked.why, spans };
	return { kind: "value", value: checked.e164, isInferred: false, wasCorrected, spans };
}

const NAME_HEAD =
	/^(?:はい|ええ|うん|えっと|えーと|あの|あ|では|じゃあ|いいえ|いえ|いや|違います|ちがいます|違って|すみません|すいません|お待たせしました|、|。)*(?:(?:お)?(?:名前|なまえ|名字|苗字)は|予約(?:の)?名は|私は?|わたくし(?:は)?|わたし(?:は)?|僕は?)?、?/;
const NAME_TAIL =
	/(?:、|。)?(?:と申します|ともうします|と言います|といいます|と申し?ます|になります|でございます|でお願い(?:いた)?します|でおねがいします|で予約(?:を)?お願いします|の名前で|の名で|名義で|(?:と|って)(?:読|よ)みます|(?:と|って)書きます|なんですけど|なんですが|ですけれども?|ですけど|ですが|です|だ)?(?:。|、|!)*$/;
const NOT_A_NAME =
	/^(?:はい|いいえ|いえ|うん|ええ|そう|大丈夫|だいじょうぶ|結構|もう|ちょっと|すみません|わかり|分かり|特に|とくに|無し|なし|ない|名前|電話|番号|予約|お願い|こんにちは|こんばんは|もしもし|人|席|個室|料理|子ども|大人)|^(?:はあ|はぁ|へえ|ふーん|ん|え|あ)$/;
/** 文の形。登録に無い名前（«しみずやま» など）を名前と認める前に、文ではないことを確かめる */
const IS_SENTENCE =
	/(?:ます|ません|ました|ください|下さい|でした|です|ですか|ますか|たい|ほしい|ない|する|した|して|しょう|けど|から|ので|んで|なんで|とか|よね|かな|てる|ている|にして|がいい|でいい|だけ|まで|より|くらい|ぐらい)$|(?:ました|ません|ください|お待たせ|やっぱ|やはり|待って|ちょっと|どう|なに|何|どこ|いつ|いくら|もう一度|もしも|変更|やめ|きゃんせる|キャンセル|予約|駐車|アレルギー|コース|明日|明後日|今日|昨日|来週|今週|再来週|来月|今月|曜日|[月火水木金土日]曜|週末|午前|午後|時半|誕生日|おまかせ|お任せ|ありがと|お願い|電話|番号|人数|時間|住所|場所)/;
const NAME_LETTERS = /^[一-龥々﨑髙ぁ-んァ-ヶーa-zA-Z・]{1,16}$/;

export type HeardName = {
	/** 台帳へ入れる形。読みが分かればカタカナ */
	name: string;
	/** よくある名字に当たったか。当たらなければ 1 度だけ復唱する */
	isKnown: boolean;
};

function toName(candidate: string): HeardName | null {
	const text = candidate.replace(/(?:様|さま|さん)$/, "");
	if (!NAME_LETTERS.test(text)) return null;
	const kana = toKatakana(toHiragana(text));
	const isKana = /^[ァ-ヶー・]+$/.test(kana);
	// «ないとう»«いいだ» のような名字は、文の形や «ない» で始まる言葉より先に認める
	if (isKana && isKnownKanaSurname(text)) return { name: kana, isKnown: true };
	if (NOT_A_NAME.test(text)) return null;
	const surname = surnameAtStart(text);
	if (surname) return { name: readingsOf(surname)[0], isKnown: true };
	if ((isKana && text.length < 2) || IS_SENTENCE.test(text)) return null;
	return { name: isKana ? kana : text, isKnown: false };
}

/** «わ、た、な、べ» のように 1 字ずつ言われた名前 */
const joinSpelled = (raw: string): string =>
	raw.replace(
		/(^|[、。\s])((?:[ぁ-んァ-ヶ][、・\s]+)+[ぁ-んァ-ヶ])(?:[、・\s]+)?(?=$|[。]|です|と|と申)/g,
		(_, before: string, letters: string) => before + letters.replace(/[、・\s]/g, ""),
	);

/** «渡る辺と書いて渡辺»«カタカナでスミス»«見本商事の佐藤» の、名前のところ */
function toldName(piece: string): string {
	if (toName(piece)?.isKnown && (isKnownKanaSurname(piece) || readingsOf(piece).length > 0)) return piece;
	const explained =
		/(?:(?:と|って)書いて|(?:かたかな|カタカナ|片仮名|ひらがな|平仮名|漢字)で|で(?=[一-龥]{1,4}$))(.+)$/.exec(piece);
	if (explained) return explained[1];
	const tail = piece.split("の").pop()!;
	return tail !== piece && (readingsOf(tail).length > 0 || /^[ァ-ヶー]+$/.test(tail)) ? tail : piece;
}

export type HearNameOptions = {
	isAsked?: boolean;
	/** 日付・用件・質問など、名前ではないことも言っている。よくある名字か、名乗りの形だけを取る */
	hasOther?: boolean;
};

/**
 * 名前。聞いた直後は返事そのものを名前とみなす。それ以外は «◯◯と申します» のように
 * 名乗りの形が付いたものだけを取る（ほかの言葉を名前にしない）
 */
export function hearName(text: SpeechText, options: HearNameOptions = {}): HeardName | null {
	const raw = joinSpelled(text.raw);
	const introduced =
		/(?:名前は|なまえは|名字は|苗字は|予約名は)、?([^、。はがを\s]{1,16}?)(?=で|、|。|です|と(?:申|言|い|も)|$)/.exec(
			raw,
		) ?? /(?:^|[、。]|私、?|わたくし、?|の、?)([^、。はがをでに\s\d]{1,16}?)と(?:申し|もうし|言い|いい)ます/.exec(raw);
	const named = introduced && toName(introduced[1]);
	if (named) return named;
	if (options.isAsked) {
		// «鈴木じゃなくて佐藤です» は、言い直した後だけを見る
		const corrected = /^.*(?:じゃなくて?|ではなくて?|、(?:いや|いえ|違います|ちがいます))、?(.+)$/.exec(raw);
		const retold = corrected && hearName({ ...text, raw: corrected[1] }, options);
		if (retold) return retold;
		// «佐藤、佐賀の佐に藤です» は最初の切れ目まで。«お待たせしました、田中です» は後ろの句
		const told = raw
			.split(/[、。?!]/)
			.map((piece) => toldName(piece.replace(NAME_HEAD, "").replace(NAME_TAIL, "").replace(/\s/g, "")));
		const pieces = told.map(toName).filter((name): name is HeardName => name !== null);
		// «山崎、やまさきです»«一、にのまえと読みます» は、言ってくれた読みで控える
		const [first, second] = told;
		if (second && /[一-龥]/.test(first) && /^[ぁ-んァ-ヶー]{2,}$/.test(second)) {
			const reading = toKatakana(second);
			const readings = readingsOf(first);
			if (readings.includes(reading)) return { name: reading, isKnown: true };
			if (readings.length === 0 && NAME_LETTERS.test(first) && toName(second)) return toName(second);
		}
		const known = pieces.find((name) => name.isKnown);
		if (known) return known;
		if (!options.hasOther && pieces.length > 0) return pieces[0];
	}
	for (const piece of raw.split(/[、。?!]/)) {
		const m =
			/^(?:はい)?(.{1,30}?)(?:様|さん)?(?:です|なんです|の名前で|の名で|名義で|でお願い(?:いた)?します|で$)/.exec(
				piece,
			);
		if (!m) continue;
		// 名乗りの形が弱いときは、よくある名字に当たったものだけ。«4 人で佐藤です» は助詞の後ろも見る
		for (const candidate of [m[1], m[1].split(/した|して(?:い)?る|[でにのはが]/).pop()!]) {
			const found = toName(candidate);
			if (found?.isKnown) return found;
		}
	}
	return null;
}

/** 文の中で、その人の名字が «◯◯です» まで含めてどこにあるか。漢字でもかなでも当てる */
export function nameSpan(text: string, name: string): Span | null {
	for (let start = 0; start < text.length; start++) {
		for (let end = Math.min(text.length, start + 12); end > start; end--) {
			if (!isSameSurname(text.slice(start, end), name)) continue;
			const tail = /^(?:様|さま|さん)?(?:です|と申します|ともうします|でお願いします)?/.exec(text.slice(end))![0];
			return { start, end: end + tail.length };
		}
	}
	return null;
}

/** «予約番号は A1B2»。電話で言える短い番号なので、番号の話だと分かるときだけ取る */
export function hearBookingCode(text: SpeechText): string | null {
	const m = /予約番号(?:は|が|の)?、?(.+)$/.exec(text.plain);
	// «予約番号は分からないんですが、090-…» の数字は、予約番号ではない
	if (!m || /^(?:を|も)?、?(?:分から|わから|忘れ|わすれ|無|な[いく]|覚えて)/.test(m[1])) return null;
	const typed = /^([a-z]*\d[a-z0-9]{2,19})/.exec(m[1].replace(/[-、\s]/g, ""));
	if (typed) return typed[1].toUpperCase();
	const [run] = digitRuns(m[1], 3);
	return run ? run.digits : null;
}
