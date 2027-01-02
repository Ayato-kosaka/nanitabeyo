/**
 * #2238 本番のビルドに、開発環境だけの料金の読み込み（features/lp/devPricing.server.tsx）が入っていないことを確認する。
 *
 *   node scripts/assert-site-build.mjs [配信するフォルダ]
 *
 * VITE_ENABLE_DEV_TOOLS=1 のビルドは対象外。1 件でも見つかった場合は終了コード 1 とし、配信しない。
 */
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

const MARKERS = ["lp-pricing", "#pricing="];
const root = path.resolve(process.argv[2] ?? path.join(import.meta.dirname, "../build/client"));

if (process.env.VITE_ENABLE_DEV_TOOLS === "1") {
	console.log("site build: 開発環境のビルドのため、確認しない");
} else {
	const files = (await readdir(root, { recursive: true })).filter((file) => /\.(?:html|js|data)$/.test(file));
	const found = [];
	for (const file of files) {
		const text = await readFile(path.join(root, file), "utf8");
		if (MARKERS.some((marker) => text.includes(marker))) found.push(file);
	}
	for (const file of found) console.error(`開発環境だけの料金の読み込みが入っています: ${file}`);
	console.log(`site build: ${files.length} 件を確認し、${found.length} 件`);
	if (files.length === 0 || found.length > 0) process.exitCode = 1;
}
