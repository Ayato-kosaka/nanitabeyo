// #2194 introspect の結果を、コミット済みの schema.prisma へ «足すだけ» で取り込む。
//
//   node scripts/local-business/merge-prisma-schema.mjs <公開済み> <いまの schema.prisma> <introspect 結果> <出力>
//
// 【設計】手元の DB は migration を先頭から流して作るので、本物とは列の並びが違い、postgis の代用品では
// location の型も違って見える。introspect の結果をそのまま置くと、一般向けのコードが使っている型まで動く。
// そこで、既にある欄は **コミット済みの行のまま** にし、増えたモデルと増えた欄（関係）だけを取り込む。
// 既にある欄が消えて見えたときは、migration の間違いなので止める。
// 守るのは «公開済み»（origin/main）にあるモデルだけ。まだどこにも当てていない表は migration がそのまま正。
import { readFileSync, writeFileSync } from "node:fs";

const [releasedPath, currentPath, pulledPath, outPath] = process.argv.slice(2);
const released = readFileSync(releasedPath, "utf8");
let pulled = readFileSync(pulledPath, "utf8");

// 型にはまだ出さない列。restaurants は生 SQL と converters が «全部の列» を写しているので、型に出すと
// 一般向けの API が «この列が当たった DB» でしか動かなくなる。使う人が restaurants.repository.ts・
// users.repository.ts・shared/converters/convert_restaurants.ts を追従させるときに、ここから外す
const HELD = { restaurants: ["closed_at", "locked_columns"] };

// main にあるが、本番には未適用の表（infra/supabase/migrations/README.md の規則 5）。元の migration を直接修正
// できるため、introspect の結果をそのまま使う。本番へ適用した時点で、この一覧から外す
const REBUILT = new Set([
	"restaurant_menus",
	"restaurant_menu_sections",
	"restaurant_menu_items",
	"restaurant_menu_item_options",
	"restaurant_menu_item_media",
	"restaurant_social_accounts",
	"restaurant_featured_media",
	"restaurant_replies",
	"courses",
]);

const MODEL = /^model (\w+) \{\n([\s\S]*?)^\}/gm;
const models = (text) =>
	new Map([...text.matchAll(MODEL)].map((m) => [m[1], { whole: m[0], lines: m[2].split("\n") }]));
const isField = (line) => line.trim() !== "" && !/^\s*(@@|\/\/)/.test(line);
const fieldName = (line) => line.trim().split(/\s+/)[0];

const before = models(released);
const current = models(readFileSync(currentPath, "utf8"));
const after = models(pulled);

for (const [name, old] of before) {
	if (REBUILT.has(name)) continue;
	const now = after.get(name);
	if (!now) throw new Error(`model ${name} が introspect の結果にありません（表の名前が別スキーマと重複した可能性）`);
	const nowFields = new Map(now.lines.filter(isField).map((line) => [fieldName(line), line]));
	// 上の一覧の表との関係の欄は、表の廃止か、外部キーの変更で無くなる
	const oldFields = old.lines.filter(isField).filter((line) => {
		const type = line.trim().split(/\s+/)[1].replace(/[[\]?]/g, "");
		return nowFields.has(fieldName(line)) || !REBUILT.has(type);
	});
	const oldNames = new Set(oldFields.map(fieldName));
	const lost = [...oldNames].filter((field) => !nowFields.has(field));
	if (lost.length > 0) throw new Error(`model ${name} の欄が消えています: ${lost.join(", ")}`);

	const kept = oldFields[Symbol.iterator]();
	const fields = [...nowFields].map(([field, line]) => {
		if (oldNames.has(field)) return kept.next().value;
		return HELD[name]?.includes(field) && !line.includes("@ignore") ? `${line} @ignore` : line;
	});
	const rest = now.lines.filter((line) => !isField(line));
	pulled = pulled.replace(now.whole, () => `model ${name} {\n${[...fields, ...rest].join("\n")}}`);
}

// Prisma が扱えない型の配列（cidr[] など）に、introspect は «@default([])» と書くが validate がそれを断る。
// 既定を消すと «必須の欄» になって create そのものが使えなくなるので、DB 側の既定として書く。
pulled = pulled.replace(
	/(Unsupported\("_(\w+)"\)\[\]\s+)@default\(\[\]\)/g,
	(_, field, type) => `${field}@default(dbgenerated("'{}'::${type}[]"))`,
);

writeFileSync(outPath, pulled);
const added = [...after.keys()].filter((name) => !current.has(name));
console.log(`全 ${after.size} モデル。増えたもの: ${added.join(", ") || "なし"}`);
