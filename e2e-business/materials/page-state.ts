import type { Page } from "@playwright/test";

/** 画面が落ち着くまで待つ（書体・画像・読み込み中の表示・動き）。固定の秒数では待たない */
export async function settle(page: Page, timeout = 20_000): Promise<void> {
	const until = Date.now() + timeout;
	let reason = "";
	for (let calm = 0; calm < 3; ) {
		if (Date.now() > until) throw new Error(`画面の表示が ${timeout / 1000} 秒以内に完了しませんでした（${reason}）`);
		await page.waitForTimeout(80);
		reason = await page
			.evaluate(() => {
				const isShown = (node: Element) => {
					const box = node.getBoundingClientRect();
					return (
						node.checkVisibility({ opacityProperty: true, visibilityProperty: true }) &&
						box.width > 0 &&
						box.bottom > 0 &&
						box.top < innerHeight
					);
				};
				if (document.fonts.status !== "loaded" || !document.body?.innerText.trim()) return "書体または本文";
				const busy = "[aria-busy=true],[data-skeleton],.animate-pulse,.animate-spin";
				if ([...document.querySelectorAll(busy)].some(isShown)) return "読み込み中の表示";
				if ([...document.images].some((image) => isShown(image) && !image.complete)) return "画像";
				const isMoving = (motion: Animation) => {
					const timing = motion.effect?.getComputedTiming();
					return motion.playState === "running" && Number(timing?.endTime) < 5000;
				};
				return document.getAnimations().some(isMoving) ? "動き" : "";
			})
			.catch(() => "画面の移動");
		calm = reason ? 0 : calm + 1;
	}
}

/** 実行時の URL。画面と、生成した資料の両方の検査に使用する */
export const LEAK = /(localhost|127\.0\.0\.1|\.invalid\b)[^\s"'<]{0,40}/;
/** 実在する可能性のある携帯電話の番号（090 の次が 0 の番号は割り当てが無いため、見本に使用する） */
const PHONE = /(?<!\d)0[5789]0-?(?!0)\d{4}-?\d{4}(?!\d)/;

/** 資料に載せられない表示を調べる。撮影したあとの画像からは検出できないため、撮影の時点で行う */
export async function inspect(page: Page): Promise<string[]> {
	const { text, broken, over } = await page.evaluate(() => {
		const fields = [...document.querySelectorAll<HTMLInputElement>("input, textarea")];
		const { scrollWidth, clientWidth } = document.documentElement;
		return {
			text: [document.body.innerText, ...fields.map((field) => field.value || field.placeholder)].join("\n"),
			broken: [...document.images]
				.filter((image) => image.complete && !image.naturalWidth && image.checkVisibility())
				.map((image) => image.currentSrc.split("?")[0]!.slice(-60)),
			over: scrollWidth - clientWidth,
		};
	});
	return [
		...[LEAK, PHONE].flatMap((rule) => (text.match(rule) ? [`載せられない文字: ${text.match(rule)![0]}`] : [])),
		...broken.map((image) => `表示できない画像: ${image}`),
		...(over > 0 ? [`横のはみ出し: ${over}px`] : []),
	];
}
