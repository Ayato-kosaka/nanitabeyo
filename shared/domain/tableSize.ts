/** 配置図に並べる卓の間隔。縦も横も同じにする */
export const TABLE_GAP = 20;

/**
 * 人数から決める、配置図の卓の大きさ。
 *
 * 【設計】高さをそろえ、入る人数の違いは幅で示す。どの卓も同じ大きさにすると、2 名の卓と宴会の卓を見分けられない。
 * 縦横比は «卓名・人数・残り時間» の 3 行が過不足なく入る形にする。
 */
export function tableSizeOf(
	maxParty: number,
	shape: "rect" | "round" | "counter" = "rect",
): { width: number; height: number } {
	if (shape === "counter") return { width: Math.min(1000, Math.max(240, maxParty * 60)), height: 70 };
	if (shape === "round") return { width: 110, height: 110 };
	const width = maxParty <= 2 ? 120 : maxParty <= 4 ? 160 : maxParty <= 8 ? 220 : 280;
	return { width, height: 90 };
}
