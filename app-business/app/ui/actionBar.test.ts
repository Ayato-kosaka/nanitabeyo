import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { trackActionBar } from "./actionBar";

const published = () => document.documentElement.style.getPropertyValue("--action-bar-h");
const barOf = (height: number) => {
	const bar = document.createElement("div");
	Object.defineProperty(bar, "offsetHeight", { value: height, configurable: true });
	return bar;
};
let resized: (() => void)[] = [];

beforeEach(() => {
	resized = [];
	vi.stubGlobal(
		"ResizeObserver",
		class {
			constructor(changed: () => void) {
				resized.push(changed);
			}
			observe() {}
			disconnect() {}
		},
	);
});
afterEach(() => vi.unstubAllGlobals());

it("固定した操作の欄の高さを出し、欄が無くなったら消す（通知が操作のボタンに重ならないため）", () => {
	const bar = barOf(72);
	const stop = trackActionBar(bar)!;
	expect(published()).toBe("72px");

	// お断りの記録の行が増えた
	Object.defineProperty(bar, "offsetHeight", { value: 180, configurable: true });
	resized[0]!();
	expect(published()).toBe("180px");

	// 画面の上に、欄のある登録画面を重ねて開き、閉じた
	const stopSheet = trackActionBar(barOf(210))!;
	expect(published()).toBe("210px");
	stopSheet();
	expect(published()).toBe("180px");
	stop();
	expect(published()).toBe("");
});
