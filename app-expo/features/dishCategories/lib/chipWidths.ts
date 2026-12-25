/** 語の途中でも改行できる文字（日本語・中国語） */
const BREAKABLE = /[\u3040-\u30ff\u3400-\u9fff]/;
const HANGUL = /[\uac00-\ud7af]/;
/** 太字の英字 1 文字の幅（全角 1 文字を 1 とした値）。語が途中で改行されないように、平均より広く見積もる */
const LETTER_EM = 0.66;

/** 絵文字 1 字の幅（全角 1 文字を 1 とした値） */
const EMOJI_EM = 1.4;
const EMOJI = /[\p{Extended_Pictographic}\ufe0f]+/u;

/**
 * 途中で改行できない語のうち、最も長いものの幅。
 *
 * @param withEmoji 絵文字を、後に続く語と同じ行に置く。絵文字の後は改行できるため、置けない場合は語だけを数える
 */
const longestWordEm = (label: string, withEmoji: boolean): number =>
	Math.max(
		0,
		...label
			.split(/\s+/)
			.filter((word) => !BREAKABLE.test(word))
			// 結合文字（アクセント・ヒンディー語の母音記号など）は、幅に数えない
			.map(
				(word) =>
					(withEmoji && EMOJI.test(word) ? EMOJI_EM : 0) +
					[...word.replace(/[\p{Extended_Pictographic}\p{Mn}\ufe0f]/gu, "")].reduce(
						(sum, char) => sum + (HANGUL.test(char) ? 1 : LETTER_EM),
						0,
					),
			),
	);

/**
 * 横 1 行に並べるチップの幅。
 *
 * #2235 【バグ】3 等分に固定すると、幅 360 の英語で「Reasonable」が「Reasonabl／e」と語の途中で改行される。
 * どの語も収まる場合は等分し、収まらないチップだけを広げて、残りをほかのチップで等分する。
 *
 * @param rowWidths 行の幅の候補（チップの間隔を除く）。狭い順に渡し、すべての語が収まる最も狭い幅を使う。
 *   絵文字だけの行ができない幅を先に探し、無ければ語だけが収まる幅にする
 * @param inset チップの枠と左右の余白の合計
 */
export function chipWidths(
	labels: readonly string[],
	rowWidths: readonly [number, ...number[]],
	fontSize: number,
	inset: number,
): number[] {
	const plans = [true, false].flatMap((withEmoji) => {
		const needs = labels.map((label) => Math.ceil(longestWordEm(label, withEmoji) * fontSize) + inset);
		const total = needs.reduce((sum, need) => sum + need, 0);
		return rowWidths.map((rowWidth) => ({ needs, total, rowWidth }));
	});
	const { needs, total, rowWidth } = plans.find((plan) => plan.total <= plan.rowWidth) ?? plans[plans.length - 1]!;
	// 最も広い幅でも収まらない場合は、語の長さの比で分ける
	if (total > rowWidth) return needs.map((need) => (need / total) * rowWidth);
	const widths = new Map<number, number>();
	for (;;) {
		const rest = needs.map((_, index) => index).filter((index) => !widths.has(index));
		const share = (rowWidth - [...widths.values()].reduce((sum, width) => sum + width, 0)) / Math.max(rest.length, 1);
		const wide = rest.filter((index) => needs[index]! > share);
		if (wide.length === 0) return needs.map((_, index) => widths.get(index) ?? share);
		for (const index of wide) widths.set(index, needs[index]!);
	}
}
