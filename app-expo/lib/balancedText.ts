/** 日本語の文字。この文字の並びは、語の途中でも改行される */
const JAPANESE = /[\u3040-\u30ff\u3400-\u9fff]/;
const HALF_WIDTH = /[\u0021-\u00ff\uff61-\uff9f]/;

/**
 * 改行してよい位置。先に書いたものを優先する。
 * 読点の直後 → 空白 → 開き括弧の直前 → 中黒の直後（「つくね（たれ・塩）」は「つくね」と「（たれ・塩）」に分ける）
 * → 助詞の直後（「半熟卵のポテトサラダ」は「半熟卵の」と「ポテトサラダ」に分ける） → ひらがなと、漢字・カタカナの境目
 * keep は、区切りの文字をどちらの行に残すか。古い iOS のブラウザで動くように、後読みの正規表現は使わない
 */
const BREAKS: readonly { at: RegExp; keep: "none" | "after" | "before" }[] = [
	{ at: /、/g, keep: "before" },
	{ at: /[ \u3000]+/g, keep: "none" },
	{ at: /[（(【「]/g, keep: "after" },
	{ at: /・/g, keep: "before" },
	{ at: /[のとをにで](?=[\u30a1-\u30fa\u3400-\u9fff])/g, keep: "before" },
	// 「焼き鳥」「盛り合わせ」のような 1 文字の送り仮名では分けない
	{ at: /[\u3041-\u309f]{2}(?=[\u30a1-\u30fa\u3400-\u9fff])/g, keep: "before" },
];

/**
 * 日本語の名称が 1 行に収まらないとき、語の途中ではなく、読点・空白・開き括弧・中黒・文節の位置で 2 行に分ける。
 *
 * 例: 「炭火やきとり とり弥 渋谷店」が「炭火やきとり と／り弥 渋谷店」になるのを防ぐ。
 * 2 行に収まらない名称と、日本語を含まない名称（もともと空白で改行される）は、そのまま返す。
 *
 * @param maxEm 1 行に入る全角の文字数
 * @param spacingEm 字間（全角 1 文字を 1 とした値）
 */
export function breakAtWord(name: string, maxEm: number, spacingEm = 0): string {
	const widthOf = (text: string) =>
		[...text].reduce((sum, char) => sum + (char === " " ? 0.3 : HALF_WIDTH.test(char) ? 0.6 : 1) + spacingEm, 0);
	if (!JAPANESE.test(name) || widthOf(name) <= maxEm) return name;
	for (const { at, keep } of BREAKS) {
		const halves = [...name.matchAll(at)].map(({ 0: mark, index }) => {
			const end = index + mark.length;
			const lines = [name.slice(0, keep === "before" ? end : index), name.slice(keep === "after" ? index : end)];
			return { lines, width: Math.max(...lines.map(widthOf)) };
		});
		const [best] = halves
			.filter(({ lines, width }) => width <= maxEm && lines.every(Boolean))
			.sort((a, b) => a.width - b.width);
		if (best) return best.lines.join("\n");
	}
	return name;
}
