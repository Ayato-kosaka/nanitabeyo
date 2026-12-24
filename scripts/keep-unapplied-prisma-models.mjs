// #2194 introspect した schema.prisma に、**その DB にまだ無いスキーマの model** を残す。
//
// 使い方: node scripts/keep-unapplied-prisma-models.mjs <コミット済み> <introspect 結果（上書きする）>
//
// 【設計】db-migrate.yml は開発用の DB を introspect した結果をそのまま main へ commit する。
// 業務スキーマ（business / booking …）を入れる前の DB から取ると、その model が全部消えた
// schema.prisma が main へ入り、店向けのコードが丸ごと型エラーになる。
// 残すのは «スキーマごと無い» ものだけ。1 度でも作られたスキーマは DB の姿が正である。
//
// 人が付けた `@ignore`（DB にはあるが、まだ型に出さない列）も引き継ぐ。introspect はこれを知らないので、
// 落とすと一般向けの API が «その列が当たった DB» でしか動かない版へ黙って変わる。

import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** model / enum を、直前の `///` ごと 1 つのかたまりとして取り出す */
function blocks(text) {
	const re = /(?:^\/\/\/.*\n)*^(model|enum|view) (\w+) \{\n[\s\S]*?^\}\n?/gm;
	return [...text.matchAll(re)].map((match) => ({
		key: `${match[1]} ${match[2]}`,
		name: match[2],
		schema: /^\s*@@schema\("([^"]+)"\)/m.exec(match[0])?.[1],
		text: match[0].endsWith("\n") ? match[0] : `${match[0]}\n`,
		index: match.index,
	}));
}

const isField = (line) => line.trim() !== "" && !/^\s*(@@|\/\/)/.test(line);
const isIgnored = (line) => isField(line) && /\s@ignore\b/.test(line);
const fieldName = (line) => line.trim().split(/\s+/)[0];
const typeName = (line) =>
	line
		.trim()
		.split(/\s+/)[1]
		?.replace(/[?[\]]/g, "");

/** pulled に無いものを、committed での «1 つ前の要素» のすぐ後ろへ差し込む */
function insertAfterPrevious(pulled, committed, wanted, keyOf) {
	const out = [...pulled];
	let previous = -1;
	for (const item of committed) {
		const at = out.findIndex((other) => keyOf(other) === keyOf(item));
		if (at !== -1) previous = at;
		else if (wanted(item)) out.splice(++previous, 0, item);
	}
	return out;
}

export function keepUnapplied(committedText, pulledText) {
	const committed = blocks(committedText);
	const pulled = blocks(pulledText);
	const inDb = new Set(pulled.map((block) => block.schema));
	const carried = committed.filter((block) => block.schema && !inDb.has(block.schema));
	const carriedNames = new Set(carried.map((block) => block.name));

	const committedByKey = new Map(committed.map((block) => [block.key, block]));
	const merged = pulled.map((block) => {
		const old = committedByKey.get(block.key);
		if (!old) return block;
		// 残す model への関係の欄は、相手側（一般向けの表）にも 1 行ずつある
		const ignored = new Set(old.text.split("\n").filter(isIgnored).map(fieldName));
		const lines = block.text
			.split("\n")
			.map((line) => (isField(line) && ignored.has(fieldName(line)) && !isIgnored(line) ? `${line} @ignore` : line));
		const first = lines.findIndex((line) => line.endsWith("{")) + 1;
		const last = lines.findLastIndex(isField);
		const fields = insertAfterPrevious(
			lines.slice(first, last + 1),
			old.text.split("\n").filter((line) => line.startsWith("  ") && isField(line)),
			(line) => carriedNames.has(typeName(line)),
			(line) => (isField(line) ? fieldName(line) : Symbol(line)),
		);
		return { ...block, text: [...lines.slice(0, first), ...fields, ...lines.slice(last + 1)].join("\n") };
	});

	const ordered = insertAfterPrevious(
		merged,
		committed,
		(block) => carriedNames.has(block.name),
		(block) => block.key,
	);
	const head = pulledText.slice(0, pulled[0].index);
	return {
		text: head + ordered.map((block) => block.text).join("\n"),
		schemas: [...new Set(carried.map((block) => block.schema))].sort(),
		count: carried.length,
	};
}

// テストから import されたときは実行しない
if (process.argv[1] === fileURLToPath(import.meta.url)) {
	const [committedPath, pulledPath] = process.argv.slice(2);
	const result = keepUnapplied(readFileSync(committedPath, "utf8"), readFileSync(pulledPath, "utf8"));
	writeFileSync(pulledPath, result.text);
	console.log(
		result.count === 0
			? "✅ すべてのスキーマが DB にあります。introspect の結果をそのまま使います"
			: `✅ DB にまだ無いスキーマ（${result.schemas.join(", ")}）の ${result.count} 個をコミット済みの定義から残しました`,
	);
}
