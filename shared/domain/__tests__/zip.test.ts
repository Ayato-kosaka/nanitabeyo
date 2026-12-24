import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { toZip } from "../zip";

describe("ZIP", () => {
	it("一般の道具で開け、日本語の名前と中身がそのまま戻る", () => {
		const dir = mkdtempSync(join(tmpdir(), "zip-"));
		const files = [
			{ name: "予約.csv", text: "\ufeff名前,人数\r\n山田,2\r\n" },
			{ name: "空.csv", text: "" },
		];
		writeFileSync(join(dir, "a.zip"), toZip(files, new Date(2026, 11, 24, 19, 30, 10)));
		const code =
			"import sys,zipfile,json;z=zipfile.ZipFile(sys.argv[1]);assert z.testzip() is None;" +
			"print(json.dumps([[i.filename,z.read(i).decode('utf-8'),list(i.date_time)] for i in z.infolist()]))";
		const out = JSON.parse(execFileSync("python3", ["-c", code, join(dir, "a.zip")], { encoding: "utf8" }));
		assert.deepEqual(
			out,
			files.map((file) => [file.name, file.text, [2026, 12, 24, 19, 30, 10]]),
		);
		assert.equal(readFileSync(join(dir, "a.zip")).subarray(0, 2).toString(), "PK");
	});
});
