import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, expect, it } from "vitest";

const directory = mkdtempSync(path.join(tmpdir(), "nb-site-"));
afterAll(() => rmSync(directory, { recursive: true }));
const check = (html: string, devTools = "") => {
	writeFileSync(path.join(directory, "index.html"), html);
	return spawnSync(process.execPath, [path.join(import.meta.dirname, "assert-site-build.mjs"), directory], {
		env: { ...process.env, VITE_ENABLE_DEV_TOOLS: devTools },
	}).status;
};

it("本番のビルドに、開発環境だけの料金の読み込みがあれば止める", () => {
	expect(check('<template id="lp-pricing"></template>')).toBe(1);
	expect(check("<main>店舗向けサイト</main>")).toBe(0);
	expect(check('<template id="lp-pricing"></template>', "1")).toBe(0);
});
