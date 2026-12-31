/** DB に保存できない文字: U+0000 と、対になっていないサロゲート（途中で切れた絵文字） */
const NOT_STORABLE = /[\0\p{Surrogate}]/u;

/** DB に保存できる文字だけの文か。保存できない文字は、DB まで届くと 500 になるため、入力の検査で断る */
export const isStorableText = (text: string): boolean => !NOT_STORABLE.test(text);
