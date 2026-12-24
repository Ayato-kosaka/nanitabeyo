// #2194 introspect の結果を、コミット済みの schema.prisma へ «足すだけ» で取り込む。
//
//   node scripts/local-business/merge-prisma-schema.mjs <コミット済み> <introspect 結果> <出力>
//
// 【設計】手元の DB は migration を先頭から流して作るので、本物とは列の並びが違い、postgis の代用品では
// location の型も違って見える。introspect の結果をそのまま置くと、一般向けのコードが使っている型まで動く。
// そこで、既にある欄は **コミット済みの行のまま** にし、増えたモデルと増えた欄（関係）だけを取り込む。
// 既にある欄が消えて見えたときは、migration の間違いなので止める。
import { readFileSync, writeFileSync } from "node:fs";

const [committedPath, pulledPath, outPath] = process.argv.slice(2);
const committed = readFileSync(committedPath, "utf8");
let pulled = readFileSync(pulledPath, "utf8");

const MODEL = /^model (\w+) \{\n([\s\S]*?)^\}/gm;
const models = (text) =>
	new Map([...text.matchAll(MODEL)].map((m) => [m[1], { whole: m[0], lines: m[2].split("\n") }]));
const isField = (line) => line.trim() !== "" && !/^\s*(@@|\/\/)/.test(line);
const fieldName = (line) => line.trim().split(/\s+/)[0];

const before = models(committed);
const after = models(pulled);

for (const [name, old] of before) {
	const now = after.get(name);
	if (!now) throw new Error(`model ${name} が introspect の結果にありません（表の名前が別スキーマと重複した可能性）`);
	const oldFields = old.lines.filter(isField);
	const oldNames = new Set(oldFields.map(fieldName));
	const nowFields = new Map(now.lines.filter(isField).map((line) => [fieldName(line), line]));
	const lost = [...oldNames].filter((field) => !nowFields.has(field));
	if (lost.length > 0) throw new Error(`model ${name} の欄が消えています: ${lost.join(", ")}`);

	const kept = oldFields[Symbol.iterator]();
	const fields = [...nowFields].map(([field, line]) => (oldNames.has(field) ? kept.next().value : line));
	const rest = now.lines.filter((line) => !isField(line));
	pulled = pulled.replace(now.whole, () => `model ${name} {\n${[...fields, ...rest].join("\n")}}`);
}

writeFileSync(outPath, pulled);
console.log(`既存 ${before.size} モデルはそのまま、新しく ${after.size - before.size} モデルを取り込みました`);
