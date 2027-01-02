/**
 * #2194 «何人» を聞き取る。
 *
 * 【設計】«4 人で、子どもが 1 人» は «全部で 4 人» とも «大人 4 人と子ども 1 人» とも取れる。
 * 人数の間違いはそのまま席の間違いになるので、«全部で»«大人»«うち» などの手がかりが無ければ聞き返す。
 * «私以外に 3 人»«友達 3 人と» のように話し手を数えに入れていない言い方も、足した数を挙げて確かめる。
 */
import type { Heard } from "./hearDate";
import { ENDS_BARE, isRefused, settle, type Mention, type SpeechText } from "./text";

export type PartyWords =
	| { kind: "total"; partySize: number; childCount: number | null }
	/** 子どもの数だけ言った */
	| { kind: "children"; childCount: number }
	/** «1 人増えます» */
	| { kind: "delta"; by: number };

export type PartyWhy =
	/** «4、5 人» */
	| "range"
	/** 子どもを含むのか、別なのか */
	| "with_children"
	/** 話している人を数えに入れているか */
	| "with_speaker"
	/** 大人 + 子どもと、全部の数が合わない */
	| "mismatch"
	| "several"
	/** 0 人 */
	| "too_few";

const CHILD =
	"(?:子ども|子供|こども|お子(?:さま|さん|様|ちゃん)?|小学生|中学生|幼児|園児|幼稚園児|未就学児|赤ちゃん|赤ん坊|乳児|小人|きっず|べびー)";
const ADULT = "(?:大人|おとな|成人)";
const COUNT = "(\\d{1,3})(?:人|名)?(?:様|さま|さん)?";
/** «1 人 5,000 円»«2 人用のテーブル» は人数の話ではない */
const NOT_A_PARTY = "前|目|用|よう(?!です)|掛け|がけ|席|部屋|に代|とか話|あたり|当たり|につき|分の|、?\\d{3,}円";
const COUNTED = `(\\d{1,3})(?:人|名)(?:様|さま|さん)?(?!${NOT_A_PARTY})`;
/** 来られなくなった人の言い方。plain はひらがななので «きゃんせる» */
const LEFT =
	"減|へり|へら|少なく|来られな|来れな|こられな|これな|行けな|いけな|欠席|休み|抜け|きゃんせる|だめにな|無理にな";
const JOINED = "増え|ふえ|増や|ふや|追加|ぷらす|足し";

/** 来る人の数を言うときの続き方。これ以外の «1 人が…» は、その中の誰かの話 */
const ATTENDS =
	"いい|良い|よい|希望|大人|おとな|子|こども|来|きま|きて|行|いき|いく|参加|出席|入|座|確|予約|お願い|です|でし|、|。|$";
/** «1 人がえびで、もう 1 人がそば»«2 人だけ車椅子です»«1 人えびがだめで»。全部の人数ではない */
const SOMEONE = new RegExp(
	`(?:もう|あと|うち)?\\d{1,2}(?:人|名)(?:様|さま|さん)?(?:(?:が|は|だけ(?:が|は)?)(?!、?(?:${ATTENDS}|${LEFT}|${JOINED}))|、?(?=[^で、。]{1,10}(?:だめ|駄目|苦手|あれるぎー|食べられ|食べれ)))`,
	"g",
);

/** «1 人増えます»«2 人来られなくなって»。予約の人数を変えたいという話 */
export const PARTY_CHANGE = new RegExp(
	`\\d{1,2}(?:人|名)(?:様|さま|さん)?(?:だけ|ほど|が|は|を|に|、)?(?:急に|急用で|体調不良で)?(?:${LEFT}|${JOINED})`,
);

const SPEAKER = "(?:私|わたし|わたくし|自分|僕|ぼく|俺|おれ|あたし|本人)";
/** «私以外に 3 人» */
const BESIDES_ME = new RegExp(
	`${SPEAKER}(?:以外|の?(?:ほか|他)|を除|を?抜|とは別|は別|は入れ(?:ず|ない)|は含め(?:ず|ない))`,
);
const COMPANION =
	"(?:友達|ともだち|友人|知り合い|知人|同僚|仲間|後輩|先輩|部下|上司|お客(?:様|さま|さん)?|取引先(?:の方)?|連れ|つれ|家族|親戚|両親|親|兄弟|姉妹|娘|息子)";

const isSame = (a: PartyWords, b: PartyWords) => JSON.stringify(a) === JSON.stringify(b);
const total = (partySize: number, childCount: number | null = null): PartyWords => ({
	kind: "total",
	partySize,
	childCount,
});

export type HearPartyOptions = {
	isAsked?: boolean;
	isChildrenAsked?: boolean;
	/** 文字で書かれた数字。音声認識の取り違え（«四、五人» → «45人»）を疑わない */
	isWritten?: boolean;
};

export function hearParty(text: SpeechText, options: HearPartyOptions = {}): Heard<PartyWords, PartyWhy> {
	const { plain } = text;
	type Kind = "child" | "adult" | "bare" | "sum" | "delta" | "range" | "companion";
	const found: (Mention<number> & { kind: Kind; high?: number })[] = [];
	let rest = plain.replace(SOMEONE, (words) => "\u0000".repeat(words.length));
	const take = (pattern: string, kind: Kind) => {
		for (const m of rest.matchAll(new RegExp(pattern, "g"))) {
			const start = m.index!;
			const end = start + m[0].length;
			found.push({ kind, value: Number(m[1]), high: m[2] === undefined ? undefined : Number(m[2]), start, end });
			rest = rest.slice(0, start) + "\u0000".repeat(end - start) + rest.slice(end);
		}
	};
	take(`(?:もう|あと)?(\\d{1,2})(?:人|名)(?:だけ|ほど|が|は|を|、)?(?:${JOINED})(?!て(?:\\d))`, "delta");
	const added = found.length;
	take(`(\\d{1,2})(?:人|名)(?:だけ|ほど|が|は|を|、)?(?:急に|急用で|体調不良で)?(?:${LEFT})`, "delta");
	for (let i = added; i < found.length; i++) found[i].value *= -1;
	take(`もう(\\d{1,2})(?:人|名)`, "delta");
	take(`${COMPANION}(?:が|は|の|を)?、?${COUNTED}(?=と(?!も|いう|言|の)|、?${SPEAKER})`, "companion");
	if (found.length === 0) take(`${SPEAKER}と、?${COMPANION}(?:が|の)?${COUNTED}`, "companion");
	take(`${CHILD}(?:が|は|も|の|を)?、?${COUNT}`, "child");
	take(`${ADULT}(?:が|は|も|の|だけ|のみ)?、?${COUNT}`, "adult");
	take(`(?:全部で|全員で|みんなで|合わせて|あわせて|合計で?|計|とーたるで?|総勢)、?(\\d{1,3})(?:人|名)`, "sum");
	// «18:30、2 名» の 30 や «1/9、4 人» の 9 は、時刻と日付の続き。«4 人から 5 人に変更» は幅ではない
	take(
		`(?:^|[^\\d:/時月])(\\d{1,2})(?:人|名)?(?:、|,|~|-|から(?!\\d{1,2}(?:人|名)(?:に|へ))|か|または|もしくは)(\\d{1,2})(?:人|名)(?!${NOT_A_PARTY})`,
		"range",
	);
	take(COUNTED, "bare");
	// «4 人で、1 人は車椅子です» の 1 人は、4 人の中の話
	const largest = Math.max(...found.filter((f) => f.kind === "bare").map((f) => f.value));
	for (let i = found.length - 1; i >= 0; i--) {
		const { kind, value, end } = found[i];
		if (kind === "bare" && value < largest && /^(?:は|が|だけ|のみ|、?うち)/.test(plain.slice(end))) found.splice(i, 1);
	}
	if (found.length === 0) {
		if (options.isChildrenAsked) take(`^、?(\\d{1,2})(?=${ENDS_BARE})`, "child");
		else if (options.isAsked) {
			take(`^、?(\\d{1,2})(?:、|か|~|-)(\\d{1,2})(?=${ENDS_BARE})`, "range");
			take(`^、?(\\d{1,3})(?=${ENDS_BARE})`, "bare");
		}
	}
	const onlyAdults =
		/(?:大人|おとな)(?:だけ|のみ)|(?:子ども|子供|こども|お子(?:さま|さん|様)?)(?:は|が|も)?(?:いません|いない|おりません|無し|なし|ぜろ)/.exec(
			plain,
		);
	// «大人だけじゃなくて子どももいます»
	const only = onlyAdults && isRefused(plain.slice(onlyAdults.index + onlyAdults[0].length)) ? null : onlyAdults;
	if (found.length === 0) {
		if (!only) return { kind: "none" };
		const span = { start: only.index, end: only.index + only[0].length };
		return {
			kind: "value",
			value: { kind: "children", childCount: 0 },
			isInferred: false,
			wasCorrected: false,
			spans: [span],
		};
	}
	found.sort((a, b) => a.start - b.start);
	const spans = found.map(({ start, end }) => ({ start, end }));
	/** 0 人の予約は無い。聞き違いか言い間違いなので、値にしない */
	const isPossible = (words: PartyWords) => words.kind !== "total" || words.partySize >= 1;
	const value = (words: PartyWords, wasCorrected = false): Heard<PartyWords, PartyWhy> =>
		isPossible(words)
			? { kind: "value", value: words, isInferred: false, wasCorrected, spans }
			: { kind: "invalid", why: "too_few", spans };
	const ambiguous = (list: PartyWords[], why: PartyWhy): Heard<PartyWords, PartyWhy> => {
		const possible = list.filter(isPossible);
		const options = possible.filter((words, i) => possible.findIndex((other) => isSame(other, words)) === i);
		return options.length === 0
			? { kind: "invalid", why: "too_few", spans }
			: { kind: "ambiguous", options, why, spans };
	};
	/** 種類ごとに、言い直しを片づけた後の値 */
	const pick = (kind: Kind) => {
		const settled = settle(
			plain,
			found.filter((f) => f.kind === kind),
			(a, b) => a === b,
		);
		return { values: settled.values, wasCorrected: settled.wasCorrected };
	};

	const deltas = pick("delta").values;
	const bare = pick("bare");
	const sums = pick("sum").values;
	const totals = sums.length > 0 ? sums : bare.values;
	if (deltas.length > 0 && totals.length === 0) return value({ kind: "delta", by: deltas.reduce((a, b) => a + b, 0) });

	const companions = pick("companion").values;
	if (companions.length > 0 && totals.length === 0) {
		const others = companions.reduce((a, b) => a + b, 0);
		// «私と友達 3 人» は 4 人とも、私を入れて 3 人とも取れる
		return ambiguous([total(others + 1), ...(others > 1 ? [total(others)] : [])], "with_speaker");
	}
	if (totals.length === 1 && BESIDES_ME.test(plain)) return ambiguous([total(totals[0] + 1)], "with_speaker");

	const range = found.find((f) => f.kind === "range");
	if (range && bare.values.length === 0) {
		return range.high! > range.value
			? ambiguous([total(range.value), total(range.high!)], "range")
			: ambiguous([total(range.high!), total(range.value)], "several");
	}
	if (totals.length > 1)
		return ambiguous(
			totals.map((n) => total(n)),
			"several",
		);

	// «4 人以上» は 4 人と決めていない
	const vague = found.find((f) => f.kind === "bare" && f.value === totals[0]);
	if (
		vague &&
		/^(?:以上|以下|未満|前後|から(?!に)|より)/.test(plain.slice(vague.end)) &&
		pick("child").values.length === 0
	)
		return ambiguous([total(totals[0])], "range");

	const childValues = pick("child").values;
	const adultValues = pick("adult").values;
	const childCount = childValues.length > 0 ? childValues.reduce((a, b) => a + b, 0) : only ? 0 : null;
	if (adultValues.length > 1)
		return ambiguous(
			adultValues.map((n) => total(n + (childCount ?? 0), childCount)),
			"several",
		);
	const said = totals[0];
	const corrected = bare.wasCorrected;
	const saysIncluded = /うち|中に|含め|含ん|ふくめ|入れて|いれて|込み/.test(plain);
	if (adultValues.length === 1) {
		const sum = adultValues[0] + (childCount ?? 0);
		// «大人 4 人、うち子ども 1 人» は、足すと 5 人になってしまう
		if (said === undefined && childCount && saysIncluded && childCount < adultValues[0])
			return ambiguous([total(adultValues[0], childCount), total(sum, childCount)], "with_children");
		// «大人 3 人» だけなら子どもはいない
		if (said === undefined || said === sum) return value(total(sum, childCount ?? 0), corrected);
		return ambiguous([total(sum, childCount), total(said, childCount)], "mismatch");
	}
	if (said === undefined) return value({ kind: "children", childCount: childCount ?? 0 });
	if (childCount === null) {
		// «四、五人» が «45人» と届くことがある
		const [tens, ones] = [Math.floor(said / 10), said % 10];
		if (!options.isWritten && said >= 12 && said <= 89 && ones === tens + 1)
			return ambiguous([total(tens), total(ones), total(said)], "range");
		return value(total(said), corrected);
	}
	if (childCount === 0) return value(total(said, 0), corrected);
	// «4 人で、うち子どもが 1 人»«全部で 4 人»。含むと分かる言い方のときだけ、そのまま取る
	const isIncluded = sums.length > 0 || saysIncluded || options.isChildrenAsked === true;
	if (isIncluded)
		return childCount < said
			? value(total(said, childCount), corrected)
			: ambiguous([total(said + childCount, childCount)], "mismatch");
	const options2 = [total(said + childCount, childCount)];
	if (childCount < said) options2.unshift(total(said, childCount));
	return ambiguous(options2, "with_children");
}
