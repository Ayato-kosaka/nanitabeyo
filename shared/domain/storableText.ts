/** DB に保存できない文字: U+0000 と、対になっていないサロゲート（途中で切れた絵文字） */
const NOT_STORABLE = /[\0\p{Surrogate}]/u;

/** DB に保存できる文字だけの文か。保存できない文字は、DB まで届くと 500 になるため、入力の検査で断る */
export const isStorableText = (text: string): boolean => !NOT_STORABLE.test(text);

/** 上限の長さまでの、保存できる文。`slice` だけでは、上限の位置にある絵文字が途中で切れ、保存に失敗する */
export const cutText = (text: string, max: number): string => text.slice(0, max).replace(/[\0\p{Surrogate}]/gu, "");

/** 値の中に、保存できない文字を含む文字列があるか。項目の名前も見る。深い入れ子で積み上がらないよう、再帰にしない */
export const hasUnstorableText = (value: unknown): boolean => {
	const rest: unknown[] = [value];
	while (rest.length > 0) {
		const next = rest.pop();
		if (typeof next === "string") {
			if (!isStorableText(next)) return true;
		} else if (Array.isArray(next)) {
			for (const item of next) rest.push(item);
		} else if (next !== null && typeof next === "object" && !ArrayBuffer.isView(next)) {
			for (const [key, item] of Object.entries(next)) rest.push(key, item);
		}
	}
	return false;
};
