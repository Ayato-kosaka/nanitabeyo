import { expect, test as base, type ConsoleMessage, type Page } from "@playwright/test";

export { expect };

/** 試験の中の «いま»。お試しの店の予約は日付から作られるので、固定しないと日によって空き方が変わる */
export const TODAY = "2026-12-24";
const START = Date.parse(`${TODAY}T18:00:00+09:00`);

type Guard = {
	/** わざと起こす失敗の文を許す（切断・500 など）。当たらなかったものは、最後に試験を落とす */
	allow: (pattern: RegExp) => void;
};

/**
 * どの試験でも、画面が出した例外・console のエラー・知らない所への通信があれば落とす。
 * 見た目が正しくても、CSP に触れた・部品が読めていない、はここでしか分からない。
 */
export const test = base.extend<{ guard: Guard; shiftClock: void }>({
	shiftClock: [
		async ({ context }, use) => {
			// 時計の進み方は変えずに、日付だけをずらす（timer を差し替えると、送り直しの待ちが動かない）
			await context.addInitScript((offset) => {
				const Real = Date;
				const Shifted = function (this: unknown, ...args: unknown[]) {
					if (!new.target) return new Real(Real.now() + offset).toString();
					return Reflect.construct(Real, args.length > 0 ? args : [Real.now() + offset], new.target);
				} as unknown as DateConstructor;
				Object.setPrototypeOf(Shifted, Real);
				Object.defineProperty(Shifted, "prototype", { value: Real.prototype });
				Shifted.now = () => Real.now() + offset;
				globalThis.Date = Shifted;
			}, START - Date.now());
			await use();
		},
		{ auto: true },
	],
	guard: [
		async ({ context, baseURL }, use) => {
			const allowed: RegExp[] = [];
			const problems: string[] = [];
			const home = new URL(baseURL!).host;
			const watch = (page: Page) => {
				page.on("pageerror", (error) => problems.push(`例外: ${error.message}`));
				page.on("console", (message: ConsoleMessage) => {
					if (message.type() !== "error") return;
					problems.push(`console: ${message.text()} (${message.location().url})`);
				});
				page.on("request", (request) => {
					const url = new URL(request.url());
					if (/^https?:$/.test(url.protocol) && url.host !== home) problems.push(`よそへの通信: ${url.origin}`);
				});
			};
			context.on("page", watch);
			await use({ allow: (pattern) => allowed.push(pattern) });
			const left = problems.filter((problem) => !allowed.some((pattern) => pattern.test(problem)));
			expect(left, "画面が出したエラー").toEqual([]);
		},
		{ auto: true },
	],
});

/** 通信を切った・サーバーが落ちたときに、ブラウザ自身が出す文 */
export const NETWORK_NOISE = /Failed to load resource|ERR_INTERNET_DISCONNECTED/;
