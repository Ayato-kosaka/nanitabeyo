import { by, device } from "../fixtures/e2e";

/**
 * #2350 地図を指で動かす操作（`swipe`）の対象。
 *
 * iOS では、地図そのもの（Google Maps の `GMSMapView`。`by.type` は派生クラスにも一致する）を掴む。testID だけを付けた
 * View は、React Native が中身を «子» ではなく «隣» に並べる（`ViewShadowNode.cpp` の `formsStackingContext`）。そのため、
 * iOS の Detox は «地図に覆われていて操作できない» と判定する。同じ理由で `withAncestor` でも辿れない（#1579 の
 * `activeCardChild` と同じ）。画面に地図が 2 つ以上ある場合は使えない
 *
 * @param testId 地図、または地図を包む View の testID（Android で使う）
 */
export function mapSurface(testId: string): Detox.NativeMatcher {
	return device.getPlatform() === "ios" ? by.type("GMSMapView") : by.id(testId);
}
