import { device, element } from "detox";

import { adbSync } from "./adb";

/**
 * #1963 【設計】要素の位置を読み取り、**画面の座標を指定して**タップする（Android 専用）
 *
 * ## なぜ要るのか
 * Espresso の要素タップは «画面上で見えている面積 ÷ ビュー自身の面積» が 75% 以上であることを
 * 要求し、この値は変更できない。分子は縮小表示を反映した画面上の面積、分母は**縮小前**の面積なので、
 * `transform: scale` で 0.866 倍（= √0.75）より小さく表示しているビューは、
 * **全体が見えていても必ず条件を満たさない**。
 *
 * 結果フィードのカード（`DishMediaMap` の `PARALLAX_SCALE`）は 0.85 倍で表示しており、
 * 36×36 のボタンは画面上で 31×31 になる。31² ÷ 36² = 74% で、実測値と一致する。
 * 利用者の操作には影響しない（タップ領域は欠けておらず、表示と同じ大きさで反応する）。
 *
 * ## 使い方の制約
 * - 座標のタップは «何に当たったか» を検査しない。呼び出し側は**先に可視を確かめ**、
 *   タップの後に**画面が変わったこと**を検証すること
 * - 通常の要素には `tapWhenVisible` を使うこと。ここを使うのは縮小表示の中にある要素に限る
 */

/** 左上から、縮小前の幅・高さのこの割合だけ内側を押す。縮小率が 0.3 倍を超えていれば必ず要素の中に入る */
const TAP_INSET_RATIO = 0.3;

/** `adb shell wm density` の基準値。1dp = 1px になる密度 */
const BASELINE_DENSITY = 160;

type Frame = { x: number; y: number; width: number; height: number };

/**
 * 1dp が何 px かを読む。
 *
 * @失敗時 読み取れなければ例外を投げる（1 と仮定すると、別の場所を押して «反応しない» に見えるため）
 */
function readPixelsPerDp(): number {
	const output = adbSync(["shell", "wm", "density"]);
	// 上書きがあるときは «Physical density» に続けて «Override density» が出る。有効なのは後者
	const density = /Override density: (\d+)/.exec(output)?.[1] ?? /Physical density: (\d+)/.exec(output)?.[1];
	if (!density) throw new Error(`画面の密度を読み取れませんでした（adb shell wm density の出力: ${output}）`);
	return Number(density) / BASELINE_DENSITY;
}

/**
 * 要素の内側を、画面の座標でタップする（Android 専用）。
 *
 * @param matcher 対象のマッチャ
 * @param index 複数一致する場合に選ぶ添字
 * @失敗時 要素が無い / 位置を読み取れない場合は例外を投げる
 */
export async function tapAtScreenPosition(matcher: Detox.NativeMatcher, index?: number): Promise<void> {
	const target = index === undefined ? element(matcher) : element(matcher).atIndex(index);
	const attributes = await target.getAttributes();
	const single = "elements" in attributes ? attributes.elements[0] : attributes;
	const frame = (single as { frame?: Frame } | undefined)?.frame;
	if (!frame) throw new Error(`要素の位置を読み取れませんでした: ${JSON.stringify(attributes)}`);

	// Android の frame は «画面上の左上（px）» と «縮小前の幅・高さ（px）»。device.tap は dp を受け取る
	const pixelsPerDp = readPixelsPerDp();
	const point = {
		x: Math.round((frame.x + frame.width * TAP_INSET_RATIO) / pixelsPerDp),
		y: Math.round((frame.y + frame.height * TAP_INSET_RATIO) / pixelsPerDp),
	};
	// 第 2 引数を省略すると y にステータスバーの高さが加算される。frame は画面の座標なので加算しない
	await device.tap(point, false);
}
