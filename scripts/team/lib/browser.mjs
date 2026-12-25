// playwright-core の読み込み。依存関係を追加せず、環境にあるものを PLAYWRIGHT_FROM と CHROMIUM_PATH で指定する。
import { createRequire } from "node:module";

export async function openBrowser() {
	let chromium;
	for (const from of [
		process.env.PLAYWRIGHT_FROM,
		import.meta.url,
		new URL("../../../e2e-business/package.json", import.meta.url).href,
		new URL("../../../e2e-web/package.json", import.meta.url).href,
	].filter(Boolean)) {
		try {
			const load = createRequire(from);
			try {
				({ chromium } = load("playwright-core"));
			} catch {
				({ chromium } = load("@playwright/test"));
			}
			break;
		} catch {
			// 次の場所を確認する
		}
	}
	if (!chromium) {
		console.error("playwright-core が無い。PLAYWRIGHT_FROM に、playwright-core を読み込めるファイルのパスを指定する");
		process.exit(2);
	}
	return chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {});
}
