/** 日本語の文字。この文字の並びは、語の途中でも改行される */
const JAPANESE = /[\u3040-\u30ff\u3400-\u9fff]/;
const HALF_WIDTH = /[\u0021-\u00ff\uff61-\uff9f]/;

/**
 * 空白で区切られた日本語の名称が 1 行に収まらないとき、語の途中ではなく空白で 2 行に分ける。
 *
 * 例: 「炭火やきとり とり弥 渋谷店」が「炭火やきとり と／り弥 渋谷店」になるのを防ぐ。
 * 2 行に収まらない名称と、日本語を含まない名称（もともと空白で改行される）は、そのまま返す。
 *
 * @param maxEm 1 行に入る全角の文字数
 * @param spacingEm 字間（全角 1 文字を 1 とした値）
 */
export function breakAtSpace(name: string, maxEm: number, spacingEm = 0): string {
	const widthOf = (text: string) =>
		[...text].reduce((sum, char) => sum + (char === " " ? 0.3 : HALF_WIDTH.test(char) ? 0.6 : 1) + spacingEm, 0);
	if (!JAPANESE.test(name) || widthOf(name) <= maxEm) return name;
	const halves = [...name.matchAll(/[ \u3000]+/g)].map(({ 0: space, index }) => {
		const lines = [name.slice(0, index), name.slice(index + space.length)];
		return { text: lines.join("\n"), width: Math.max(...lines.map(widthOf)) };
	});
	const [best] = halves.filter(({ width }) => width <= maxEm).sort((a, b) => a.width - b.width);
	return best?.text ?? name;
}
