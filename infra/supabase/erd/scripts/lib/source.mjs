// #2357 原本（dictionary・areas.json）の読み込みと検査。DB と画面に依存しない。
import { ERD_DIR, readSource } from "./definitions.mjs";
import { existsSync, readdirSync } from "node:fs";
import path from "node:path";

const DICTIONARY = "dictionary";

/** すべてのスキーマの説明を { "スキーマ.表": 説明 } の形にまとめる */
export function readDictionary(schemas, commit) {
	const names = commit ? schemas : listDictionarySchemas();
	return Object.fromEntries(
		names.flatMap((schema) =>
			Object.entries(readSource(`${DICTIONARY}/${schema}.json`, commit) ?? {}).map(([table, entry]) => [
				`${schema}.${table}`,
				entry,
			]),
		),
	);
}
export const readAreas = (commit) => readSource("areas.json", commit);

const listDictionarySchemas = () => {
	const dir = path.join(ERD_DIR, DICTIONARY);
	if (!existsSync(dir)) return [];
	return readdirSync(dir)
		.filter((name) => name.endsWith(".json"))
		.map((name) => name.replace(/\.json$/, ""));
};

const diagramsOf = (areas) => areas.areas.flatMap((area) => area.diagrams);
/** 原本のどのファイルの、どの項目を修正するか */
const place = (id) => {
	const [schema, table] = id.split(".");
	return `${DICTIONARY}/${schema}.json の ${table}`;
};
const isBlank = (value) => typeof value !== "string" || value.trim() === "";

/** 表の定義と原本の不一致を、修正する場所とともに返す。0 件で合格とする */
export function findSourceProblems(tables, dictionary, areas) {
	const problems = [];
	for (const [id, table] of Object.entries(tables)) {
		const entry = dictionary[id];
		if (!entry) {
			problems.push(`${place(id)}: 説明の無い表（列は ${table.columns.length} 件）`);
			continue;
		}
		for (const [key, label] of [
			["name", "日本語名"],
			["description", "説明"],
			["reason", "理由"],
		])
			if (isBlank(entry[key])) problems.push(`${place(id)}: ${label}（${key}）が無い`);
		if (typeof entry.personalData !== "boolean")
			problems.push(`${place(id)}: 個人情報の有無（personalData）が true・false ではない`);
		const defined = new Set(table.columns.map((column) => column.id));
		for (const column of defined)
			if (isBlank(entry.columns?.[column]?.name)) problems.push(`${place(id)}: 説明の無い列 ${column}`);
		for (const column of Object.keys(entry.columns ?? {}))
			if (!defined.has(column)) problems.push(`${place(id)}: 定義に無い列の説明が残っている ${column}`);
	}
	for (const id of Object.keys(dictionary))
		if (!tables[id]) problems.push(`${place(id)}: 定義に無い表の説明が残っている`);

	const drawn = new Set(diagramsOf(areas).flatMap((diagram) => diagram.tables));
	for (const id of Object.keys(tables)) if (!drawn.has(id)) problems.push(`areas.json: どの図にも含まれない表 ${id}`);
	const diagramIds = diagramsOf(areas).map((diagram) => diagram.id);
	for (const id of new Set(diagramIds.filter((id, i) => diagramIds.indexOf(id) !== i)))
		problems.push(`areas.json: 図の id が重複している ${id}`);
	const used = [
		...diagramsOf(areas).flatMap((d) => [...d.tables, ...d.related].map((id) => [`図 ${d.id}`, id])),
		...areas.logicalLinks.flatMap((link) => [link.from, link.to].map((id) => ["logicalLinks", id])),
		...areas.overview.nodes.map((node) => [`概念図 ${node.id}`, node.table]),
	];
	for (const [where, id] of used) if (!tables[id]) problems.push(`areas.json: ${where} の表が定義に無い ${id}`);
	for (const node of areas.overview.nodes)
		if (!diagramIds.includes(node.diagram))
			problems.push(`areas.json: 概念図 ${node.id} の移動先の図が無い ${node.diagram}`);
	const nodeIds = new Set(areas.overview.nodes.map((node) => node.id));
	for (const edge of areas.overview.edges)
		for (const id of [edge.from, edge.to])
			if (!nodeIds.has(id)) problems.push(`areas.json: 概念図の線が指す項目が無い ${id}`);
	return problems;
}
