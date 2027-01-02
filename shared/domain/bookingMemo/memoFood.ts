/**
 * #2282 メモの中の、アレルギーと食べられない食材の記載。
 *
 * 【設計】
 * - 品名の取り出し方は電話の聞き取り（hearWishes.ts）と同じ規則を使う。ここでは «えび、かに、そばNG»«アレルギー
 *   えび かに» のように、区切りで離れた品名が 1 つの記載であることを決める。
 * - アレルギーの記載を読み取れたかどうかと、担当者に示すかどうかを分ける。品名を特定できない記載・
 *   重い症状の記載は、書かれた文のまま確認の対象にする。
 */
import { FOOD, SEVERE, SURELY_SEVERE } from "../voice/hearWishes";
import type { MemoPiece } from "./memoText";

const FOODS = `(?:お|生|青|乾燥)?(?:${FOOD.source})(?:類|粉|製品|全般|料理)?`;
const HAS_FOOD = new RegExp(FOOD.source, "i");
export const mentionsFood = (text: string): boolean => HAS_FOOD.test(text);
/** 書かれている食材の名前。品名の中の «と»«や»（«とうもろこし»）では切らない */
const foodsIn = (text: string): string[] => [...text.matchAll(new RegExp(FOODS, "gi"))].map(([item]) => item);
/** 食材の名前だけの記載か。«えび»«えび・かに»«卵と乳» */
const isOnlyFood = (text: string): boolean =>
	HAS_FOOD.test(text) && text.replace(new RegExp(FOODS, "gi"), "").replace(/[とや・、,&. ]/g, "") === "";
/** これだけでアレルギーの記載だと分かる言葉。«えびアレ» は省略した書き方 */
const ALLERGY = /アレルギー|あれるぎー|アレルゲン|不耐症|アレ(?=$|有|あり|[ 、:)])/;
/** 食材に付いたときだけ、食べられないという記載になる言葉 */
const REFUSES =
	/NG|不可|厳禁|禁止|[✕✖×❌]|だめ|ダメ|駄目|苦手|嫌い|きらい|抜き|ぬき|除く|除いて|なし|無し|食べ(?:ら)?れ(?:な|ま)|避け|控え/i;
/** 空白で離して書いた «えび かに NG» の «NG» */
const ONLY_REFUSAL = new RegExp(`^(?:${REFUSES.source}|アレルギー)$`, "i");
const NONE = /アレルギー(?:は|も)?[:=]?(?:特に|とくに)?(?:なし|無し?|無い|ない|ありません|ございません)/;

export const isAboutFood = (text: string): boolean =>
	ALLERGY.test(text) || SURELY_SEVERE.test(text) || isOnlyFood(text) || (HAS_FOOD.test(text) && REFUSES.test(text));

/** 食材とアレルギーの言葉を除いた残り。«4名えびアレルギー» の人数を、ほかの用件の中の値として読む */
export const withoutFood = (text: string): string =>
	text.replace(new RegExp(`${FOODS}|アレルギー|${REFUSES.source}`, "gi"), "、");

/** 食べられないもの・体の状態にかかわる記載。どの書き方でも、外部のサービスへ渡さない */
export const isAboutHealth = (text: string): boolean =>
	isAboutFood(text) ||
	HAS_FOOD.test(text) ||
	REFUSES.test(text) ||
	/妊娠|妊婦|つわり|授乳|車椅子|車いす|くるまいす|障が?い|障害|病|持病|通院|入院|薬|糖尿|透析|血圧|発作|介助|歩行|杖/.test(
		text,
	);

export type FoodRecord = {
	pieces: readonly MemoPiece[];
	/** none: 無いと明記されている / unclear: 品名を特定できない */
	kind: "items" | "none" | "unclear" | "severe";
	items: readonly string[];
};

/** 食材だけの記載は、隣にアレルギーや «NG» の記載があるときに、同じ記載とみなす */
export function foodRecords(
	pieces: readonly MemoPiece[],
	hearItems: (text: string) => readonly string[],
): readonly FoodRecord[] {
	type Role = "statement" | "food" | "refusal" | null;
	const roles = pieces.map(({ label, text }): Role => {
		if (label === "allergy") return "statement";
		if (label !== null && label !== "aside") return null;
		if (isOnlyFood(text)) return "food";
		if (ONLY_REFUSAL.test(text) && !ALLERGY.test(text)) return "refusal";
		return isAboutFood(text) ? "statement" : null;
	});
	const records: FoodRecord[] = [];
	for (let start = 0; start < pieces.length; start++) {
		if (roles[start] === null) continue;
		let end = start;
		while (end < pieces.length && roles[end] !== null) end++;
		const group = pieces.slice(start, end);
		const has = (role: Role) => roles.slice(start, end).includes(role);
		// «NG» だけの文は、隣に食材が書かれているときに限る
		if (has("statement") || (has("refusal") && has("food"))) records.push(...recordsOf(group, hearItems));
		start = end;
	}
	return records;
}

function recordsOf(group: readonly MemoPiece[], hearItems: (text: string) => readonly string[]): FoodRecord[] {
	const records = group.map((piece): FoodRecord => {
		const pieces = [piece];
		if (piece.label !== "allergy" && NONE.test(piece.text)) return { pieces, kind: "none", items: [] };
		if (
			piece.label === "allergy" &&
			/^(?:特に|とくに)?(?:なし|無し?|無い|ない|ありません|ございません)$/.test(piece.text)
		)
			return { pieces, kind: "none", items: [] };
		const items = itemsIn(piece, hearItems);
		const severe = SEVERITY.exec(piece.text)?.[0];
		if (SURELY_SEVERE.test(piece.text) || (SEVERE.test(piece.text) && items.length > 0))
			return { pieces, kind: "severe", items: severe ? [...items, severe] : items };
		return { pieces, kind: items.length > 0 ? "items" : "unclear", items };
	});
	const items = records.flatMap((record) => record.items);
	// «アレルギー»«アレルギーあり» の品名は、続きの記載にある。続きが無ければ、書かれた文のまま確認を求める
	return records.flatMap((record) => {
		if (record.kind !== "unclear") return [record];
		return items.length > 0 ? [{ ...record, kind: "items" as const }] : [{ ...record, items: [record.pieces[0].raw] }];
	});
}

const SEVERITY = /アナフィラキシー|あなふぃらきしー|(?:エピペン|えぴぺん)[^ 、。]{0,8}/;
/** «お子様が卵と乳のアレルギー»«1名えび» の、品名の前にある人の言葉 */
const WHO =
	/^(?:(?:お?子(?:様|さま|さん|ども|供)?|こども|奥様|旦那様|ご?主人|お?連れ(?:様)?|ご?本人|お客様|[大小]人|\d{1,2}(?:名|人)様?)(?:の?うち)?(?:が|は|に|の|も)?)+/;

function itemsIn({ label, text }: MemoPiece, hearItems: (text: string) => readonly string[]): readonly string[] {
	const words = text
		.replace(WHO, "")
		.replace(/アレ(?=$|有|あり)/g, "アレルギー")
		.replace(SEVERITY, "アレルギー")
		.replace(/重度の?|重い/g, "")
		.replace(/で(?=アレルギー)/g, "の")
		.trim();
	if (isOnlyFood(words)) return foodsIn(words);
	// «アレルギーえび»«アレルギー有:えび、かに»
	const after = /^アレルギー(?:が|は)?(?:有り?|あり)?[:=]?(.+)$/.exec(words)?.[1];
	if (after !== undefined && isOnlyFood(after)) return foodsIn(after);
	const heard = hearItems(label === "allergy" ? `アレルギーは${words}です` : words.replace(REFUSED_FOOD, "$1がNG"));
	if (heard.length > 0) return heard;
	return foodsIn(words);
}
const REFUSED_FOOD = /^(.+?)(?:は|が|も)?(?:不可|厳禁|禁止|NG|[✕✖×❌]|抜き|ぬき|除く|なし|無し)$/i;
