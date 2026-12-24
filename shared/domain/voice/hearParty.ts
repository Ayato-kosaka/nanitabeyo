/**
 * #2194 «何人» を聞き取る。
 *
 * 【設計】«4 人で、子どもが 1 人» は «全部で 4 人» とも «大人 4 人と子ども 1 人» とも取れる。
 * 人数の間違いはそのまま席の間違いになるので、«全部で»«大人»«うち» などの手がかりが無ければ聞き返す。
 */
import type { Heard } from "./hearDate";
import { settle, type Mention, type SpeechText } from "./text";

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
	/** 大人 + 子どもと、全部の数が合わない */
	| "mismatch"
	| "several";

const CHILD =
	"(?:子ども|子供|こども|お子(?:さま|さん|様|ちゃん)?|小学生|中学生|幼児|園児|幼稚園児|未就学児|赤ちゃん|赤ん坊|乳児|小人|きっず|べびー)";
const ADULT = "(?:大人|おとな|成人)";
const COUNT = "(\\d{1,3})(?:人|名)?(?:様|さま|さん)?";
const COUNTED = "(\\d{1,3})(?:人|名)(?:様|さま|さん)?(?!前|目|に代|とか話)";

const isSame = (a: PartyWords, b: PartyWords) => JSON.stringify(a) === JSON.stringify(b);
const total = (partySize: number, childCount: number | null = null): PartyWords => ({
	kind: "total",
	partySize,
	childCount,
});

export type HearPartyOptions = { isAsked?: boolean; isChildrenAsked?: boolean };

export function hearParty(text: SpeechText, options: HearPartyOptions = {}): Heard<PartyWords, PartyWhy> {
	const { plain } = text;
	type Kind = "child" | "adult" | "bare" | "sum" | "delta" | "range";
	const found: (Mention<number> & { kind: Kind; high?: number })[] = [];
	let rest = plain;
	const take = (pattern: string, kind: Kind) => {
		for (const m of rest.matchAll(new RegExp(pattern, "g"))) {
			const start = m.index!;
			const end = start + m[0].length;
			found.push({ kind, value: Number(m[1]), high: m[2] === undefined ? undefined : Number(m[2]), start, end });
			rest = rest.slice(0, start) + "\u0000".repeat(end - start) + rest.slice(end);
		}
	};
	take(`(?:もう|あと)?(\\d{1,2})(?:人|名)(?:だけ|ほど)?(?:増え|ふえ|増や|ふや|追加|プラス)(?!て(?:\\d))`, "delta");
	const added = found.length;
	take(`(\\d{1,2})(?:人|名)(?:だけ|ほど)?(?:減|へり|へら|少なく|来られなく|来れなく|欠席)`, "delta");
	for (let i = added; i < found.length; i++) found[i].value *= -1;
	take(`もう(\\d{1,2})(?:人|名)`, "delta");
	take(`${CHILD}(?:が|は|も|の|を)?、?${COUNT}`, "child");
	take(`${ADULT}(?:が|は|も|の|だけ|のみ)?、?${COUNT}`, "adult");
	take(`(?:全部で|全員で|みんなで|合わせて|あわせて|合計で?|計|とーたるで?|総勢)、?(\\d{1,3})(?:人|名)`, "sum");
	take(`(\\d{1,2})(?:人|名)?(?:、|,|~|-|から|か|または|もしくは)(\\d{1,2})(?:人|名)(?!前|目)`, "range");
	take(COUNTED, "bare");
	if (found.length === 0) {
		if (options.isChildrenAsked) take(`^、?(\\d{1,2})(?=$|[、。]|です)`, "child");
		else if (options.isAsked) take(`^、?(\\d{1,3})(?=$|[、。]|です|で(?:お願い)?|にお願い)`, "bare");
	}
	const only =
		/(?:大人|おとな)(?:だけ|のみ)|(?:子ども|子供|こども|お子(?:さま|さん|様)?)(?:は|が)?(?:いません|いない|おりません|無し|なし|ゼロ|ぜろ)/.exec(
			plain,
		);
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
	const value = (words: PartyWords, wasCorrected = false): Heard<PartyWords, PartyWhy> => ({
		kind: "value",
		value: words,
		isInferred: false,
		wasCorrected,
		spans,
	});
	const ambiguous = (list: PartyWords[], why: PartyWhy): Heard<PartyWords, PartyWhy> => ({
		kind: "ambiguous",
		options: list.filter((words, i) => list.findIndex((other) => isSame(other, words)) === i),
		why,
		spans,
	});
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
	if (adultValues.length === 1) {
		const sum = adultValues[0] + (childCount ?? 0);
		// «大人 3 人» だけなら子どもはいない
		if (said === undefined || said === sum) return value(total(sum, childCount ?? 0), corrected);
		return ambiguous([total(sum, childCount), total(said, childCount)], "mismatch");
	}
	if (said === undefined) return value({ kind: "children", childCount: childCount ?? 0 });
	if (childCount === null) {
		// «四、五人» が «45人» と届くことがある
		const [tens, ones] = [Math.floor(said / 10), said % 10];
		if (said >= 12 && said <= 89 && ones === tens + 1)
			return ambiguous([total(tens), total(ones), total(said)], "range");
		return value(total(said), corrected);
	}
	if (childCount === 0) return value(total(said, 0), corrected);
	// «4 人で、うち子どもが 1 人»«全部で 4 人»。含むと分かる言い方のときだけ、そのまま取る
	const isIncluded =
		sums.length > 0 || /うち|中に|含め|含ん|ふくめ|入れて|いれて|込み/.test(plain) || options.isChildrenAsked === true;
	if (isIncluded)
		return childCount < said
			? value(total(said, childCount), corrected)
			: ambiguous([total(said + childCount, childCount)], "mismatch");
	const options2 = [total(said + childCount, childCount)];
	if (childCount < said) options2.unshift(total(said, childCount));
	return ambiguous(options2, "with_children");
}
