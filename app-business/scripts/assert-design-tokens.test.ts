import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, expect, it } from "vitest";

const directory = mkdtempSync(path.join(tmpdir(), "nb-tokens-"));
afterAll(() => rmSync(directory, { recursive: true }));
const check = (source: string) => {
	writeFileSync(path.join(directory, "Example.tsx"), source);
	return spawnSync(process.execPath, [path.join(import.meta.dirname, "assert-design-tokens.mjs"), directory], {
		encoding: "utf8",
	});
};

it.each([
	['<p style={{ color: "#f05537" }} />', "直書きの色"],
	['<p className="bg-linear-to-r" />', "グラデーション"],
	['<p className="text-indigo-600" />', "紫・藍"],
	["<p>✨ おすすめ</p>", "絵文字"],
	['<p className="border-l-4" />', "端だけの色の棒"],
	['<p className="backdrop-blur" />', "すりガラス"],
	['<p className="text-[10px]" />', "12px より小さい文字"],
	['<p className="animate-pulse" />', "繰り返す動き"],
])("%s を落とす", (source, name) => {
	const { status, stdout } = check(source);
	expect(status).toBe(1);
	expect(stdout).toContain(name);
});
it.each([
	"// #2194 の設計",
	'<a href="#main" className="text-ink bg-surface">本文へ</a>',
	'<path fill="#4285F4" /> // design-ok: Google の印の決まった色',
])("%s は通す", (source) => expect(check(source).status).toBe(0));
