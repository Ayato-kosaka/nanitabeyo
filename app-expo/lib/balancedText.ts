/** 日本語の文字。この文字の並びは、語の途中でも改行される */
const JAPANESE = /[\u3040-\u30ff\u3400-\u9fff]/;
const HALF_WIDTH = /[\u0021-\u00ff\uff61-\uff9f]/;

/**
 * 改行してよい位置。先に書いたものを優先する。
 * 句読点の直後 → 空白 → 開き括弧の直前 → 中黒の直後（「つくね（たれ・塩）」は「つくね」と「（たれ・塩）」に分ける）
 * → 助詞の直後（「半熟卵のポテトサラダ」は「半熟卵の」と「ポテトサラダ」に分ける） → ひらがなと、漢字・カタカナの境目
 * → 漢字とカタカナの境目（「渋谷道玄坂上ヒルズテラス店」は「渋谷道玄坂上」と「ヒルズテラス店」に分ける）
 * keep は、区切りの文字をどちらの行に残すか。古い iOS のブラウザで動くように、後読みの正規表現は使わない
 */
const BREAKS: readonly { at: RegExp; keep: "none" | "after" | "before" }[] = [
	{ at: /[、。](?![」）)])/g, keep: "before" },
	// 「おにぎり（2 個）」の括弧の中の空白では分けない
	{ at: /[ \u3000]+(?![^（(]*[）)])/g, keep: "none" },
	{ at: /[（(【「]/g, keep: "after" },
	{ at: /・/g, keep: "before" },
	{ at: /[のとをにで](?=[\u30a1-\u30fa\u3400-\u9fff])/g, keep: "before" },
	// 「焼き鳥」「盛り合わせ」のような 1 文字の送り仮名では分けない
	{ at: /[\u3041-\u309f]{2}(?=[\u30a1-\u30fa\u3400-\u9fff])/g, keep: "before" },
	{ at: /[\u3400-\u9fff](?=[\u30a1-\u30fa])/g, keep: "before" },
];

/** 行の分け方と、その良さ。`rank` は使った位置の優先順位の合計、`width` は最も長い行の幅 */
type Split = { lines: string[]; rank: number; width: number };

/**
 * 日本語の名称が 1 行に収まらないとき、語の途中ではなく、句読点・空白・開き括弧・中黒・文節の位置で分ける。
 *
 * 例: 「炭火やきとり とり弥 渋谷店」が「炭火やきとり と／り弥 渋谷店」になるのを防ぐ。
 * 行の数が最も少なく、優先する位置で分け、行の長さが近いものを選ぶ。
 * どう分けても収まらない名称と、日本語を含まない名称（もともと空白で改行される）は、そのまま返す。
 *
 * @param maxEm 1 行に入る全角の文字数
 * @param spacingEm 字間（全角 1 文字を 1 とした値）
 * @param maxLines 表示する行の上限。これより多くの行が要る名称は、省略の位置を OS に任せる
 */
export function breakAtWord(name: string, maxEm: number, spacingEm = 0, maxLines = Infinity): string {
	// 改行を含む文は、行ごとに分ける。まとめて分けると、改行の直前で分けたときに空の行ができる
	if (name.includes("\n"))
		return name
			.split("\n")
			.map((line) => breakAtWord(line, maxEm, spacingEm, maxLines))
			.join("\n");
	const widthOf = (text: string) =>
		[...text].reduce((sum, char) => sum + (char === " " ? 0.3 : HALF_WIDTH.test(char) ? 0.6 : 1) + spacingEm, 0);
	if (!JAPANESE.test(name) || widthOf(name) <= maxEm) return name;
	const cuts = BREAKS.flatMap(({ at, keep }, rank) =>
		[...name.matchAll(at)].map(({ 0: mark, index }) => {
			const end = index + mark.length;
			return { end: keep === "before" ? end : index, next: keep === "after" ? index : end, rank };
		}),
	);
	const found = new Map<number, Split | null>();
	/** start から後ろの、最も良い分け方。どう分けても収まらない場合は null */
	const splitFrom = (start: number): Split | null => {
		const known = found.get(start);
		if (known !== undefined) return known;
		let best: Split | null = null;
		for (const cut of [...cuts, { end: name.length, next: name.length, rank: 0 }]) {
			const line = name.slice(start, cut.end);
			const width = widthOf(line);
			if (cut.end <= start || width > maxEm) continue;
			const isLast = cut.end === name.length;
			const rest: Split | null = isLast ? { lines: [], rank: 0, width: 0 } : splitFrom(cut.next);
			if (!rest) continue;
			const split = {
				lines: [line, ...rest.lines],
				rank: cut.rank + rest.rank,
				width: Math.max(width, rest.width),
			};
			const gain = best
				? best.lines.length - split.lines.length || best.rank - split.rank || best.width - split.width
				: 1;
			if (gain > 0) best = split;
		}
		found.set(start, best);
		return best;
	};
	const lines = splitFrom(0)?.lines;
	return lines && lines.length <= maxLines ? lines.join("\n") : name;
}
