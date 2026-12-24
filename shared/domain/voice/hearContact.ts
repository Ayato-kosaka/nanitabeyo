/**
 * #2194 電話番号と名前を聞き取る。
 *
 * 【設計】
 * - 番号は桁数と先頭を必ず確かめる。足りない番号を «たぶんこう» と補わない（店が掛け直せなくなる）。
 * - 名前は聞き取りに失敗しても予約を止めない。番号で探せるので、2 回だめなら先へ進む。
 */
import type { Heard } from "./hearDate";
import { isKnownKanaSurname, readingsOf, surnameAtStart } from "./surnames";
import { digitRuns, settle, toHiragana, toKatakana, type SpeechText } from "./text";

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
export function saysCallerNumber(text: SpeechText): boolean {
	return /(?:この|いまの|今の|かけてる|かけている|掛けている|おかけの|こちらの)(?:電話|携帯|番号)+/.test(text.plain);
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
	/^(?:はい|ええ|うん|えっと|えーと|あの|あ|では|じゃあ|いいえ|いえ|いや|違います|ちがいます|、|。)*(?:(?:お)?(?:名前|なまえ|名字|苗字)は|予約(?:の)?名は|私は?|わたくし(?:は)?|わたし(?:は)?|僕は?)?、?/;
const NAME_TAIL =
	/(?:、|。)?(?:と申します|ともうします|と言います|といいます|と申し?ます|になります|でございます|でお願い(?:いた)?します|でおねがいします|で予約(?:を)?お願いします|の名前で|の名で|名義で|ですけど|ですが|です|だ)?(?:。|、|!)*$/;
const NOT_A_NAME =
	/^(?:はい|いいえ|いえ|うん|ええ|そう|大丈夫|だいじょうぶ|結構|もう|ちょっと|すみません|わかり|分かり|特に|とくに|無し|なし|ない|名前|電話|番号|予約|お願い|こんにちは|こんばんは|もしもし|人|席|個室|料理|子ども|大人)/;
const NAME_LETTERS = /^[一-龥々﨑髙ぁ-んァ-ヶーa-zA-Z・]{1,16}$/;

export type HeardName = {
	/** 台帳へ入れる形。読みが分かればカタカナ */
	name: string;
	/** よくある名字に当たったか。当たらなければ 1 度だけ復唱する */
	isKnown: boolean;
};

function toName(candidate: string): HeardName | null {
	const text = candidate.replace(/(?:様|さま|さん)$/, "");
	if (!NAME_LETTERS.test(text) || NOT_A_NAME.test(text)) return null;
	const surname = surnameAtStart(text);
	if (surname) return { name: readingsOf(surname)[0], isKnown: true };
	const kana = toKatakana(toHiragana(text));
	const isKana = /^[ァ-ヶー・]+$/.test(kana);
	if (isKana && text.length < 2) return null;
	return { name: isKana ? kana : text, isKnown: isKana && isKnownKanaSurname(text) };
}

/**
 * 名前。聞いた直後は返事そのものを名前とみなす。それ以外は «◯◯と申します» のように
 * 名乗りの形が付いたものだけを取る（ほかの言葉を名前にしない）
 */
export function hearName(text: SpeechText, options: { isAsked?: boolean } = {}): HeardName | null {
	const { raw } = text;
	const introduced =
		/(?:名前は|なまえは|名字は|苗字は|予約名は)、?([^、。はがを\s]{1,16}?)(?=で|、|。|です|と(?:申|言|い|も)|$)/.exec(
			raw,
		) ?? /(?:^|[、。]|私、?|わたくし、?|の、?)([^、。はがをでに\s\d]{1,16}?)と(?:申し|もうし|言い|いい)ます/.exec(raw);
	if (introduced) return toName(introduced[1]);
	if (options.isAsked) {
		// «佐藤、佐賀の佐に藤です» は最初の切れ目まで
		const body = raw.replace(NAME_HEAD, "").replace(NAME_TAIL, "");
		const whole = toName(body.replace(/\s/g, ""));
		if (whole) return whole;
		const first = body.split(/[、。]/)[0].replace(NAME_TAIL, "");
		return first ? toName(first) : null;
	}
	for (const piece of raw.split(/[、。]/)) {
		const m = /^(?:はい)?(.{1,30}?)(?:様|さん)?(?:です|の名前で|の名で|名義で|でお願いします|で$)/.exec(piece);
		if (!m) continue;
		// 名乗りの形が弱いときは、よくある名字に当たったものだけ。«4 人で佐藤です» は助詞の後ろも見る
		for (const candidate of [m[1], m[1].split(/した|して(?:い)?る|[でにのはが]/).pop()!]) {
			const found = toName(candidate);
			if (found?.isKnown) return found;
		}
	}
	return null;
}

/** «予約番号は A1B2»。電話で言える短い番号なので、番号の話だと分かるときだけ取る */
export function hearBookingCode(text: SpeechText): string | null {
	const m = /予約番号(?:は|が|の)?、?(.+)$/.exec(text.plain);
	if (!m) return null;
	const typed = /^([a-z]*\d[a-z0-9]{2,19})/.exec(m[1].replace(/[-、\s]/g, ""));
	if (typed) return typed[1].toUpperCase();
	const [run] = digitRuns(m[1], 3);
	return run ? run.digits : null;
}
