// #1976 CDN のキャッシュバスターが «1 日 1 回» の粒度であることを固定する。
//
// ## なぜこのテストが要るか
//
// `?t=${Date.now()}` だと**全アクセスがキャッシュを外して原本（GCS）へ到達する**。
// 本番ログ（2026-12-14〜12-21）で `dish_ranking_summary_load_error` の payload は
// **`HTTP 429: ` の 1 種類だけ・58 件 / 58 人**だった。251 KB の JSON を毎アクセス
// 原本から取り直していたのが真因である。
//
// 個別の URL ではなく «この形を復活させない» を固定する（CLAUDE.md §5）。

import { dailyCacheBuster } from "@/lib/cdnCacheBuster";

import { readFileSync } from "node:fs";
import { join } from "node:path";

describe("dailyCacheBuster", () => {
	test("同じ日の別時刻なら同じトークン（= CDN に当たる）", () => {
		const a = dailyCacheBuster(new Date("2026-12-21T00:00:01Z"));
		const b = dailyCacheBuster(new Date("2026-12-21T23:59:59Z"));
		expect(a).toBe("2026-12-21");
		expect(b).toBe(a);
	});

	test("日が変われば変わる（= 1 日 1 回は原本を取り直す）", () => {
		expect(dailyCacheBuster(new Date("2026-12-22T00:00:00Z"))).toBe("2026-12-22");
	});
});

describe("CDN の URL に Date.now() を混ぜない", () => {
	// ⚠️ ここは «パターン» の回帰テスト。新しい画面が同じ書き方をしたら落ちる。
	const FILES = [
		"app/[locale]/contribution-tasks/dish-ranking-summary.tsx",
		"app/[locale]/contribution-tasks/dish-category-manual-text-supply.tsx",
		"app/[locale]/contribution-tasks/dish-category-manual-image-supply.tsx",
	];

	test.each(FILES)("%s", (relative) => {
		const source = readFileSync(join(__dirname, "..", relative), "utf8");
		const cdnUrlLines = source
			.split("\n")
			.filter((line) => line.includes("CDN_PUBLIC_HOST") && (line.includes("?t=") || line.includes("?v=")));
		expect(cdnUrlLines.length).toBeGreaterThan(0);
		for (const line of cdnUrlLines) {
			expect(line).not.toContain("Date.now()");
			expect(line).toContain("dailyCacheBuster()");
		}
	});
});
