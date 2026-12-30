// #2357 表の定義と原本から、図に表示する内容を組み立てる。2 つの時点を渡すと、差分を付ける。
//
// 【設計】変更の判定は定義の比較だけで行い、「新規」などの状態を原本に書かない。
// 状態を原本に書くと、次の改修のときに以前の状態が残るためである。
import { shortType } from "./definitions.mjs";

/** 図の表に表示する列の数。残りは「ほか n 項目」とする */
const MAX_ROWS = 7;
const MAX_FOREIGN_KEYS = 5;
const MAX_CHANGED = 12;
/** 図の表では省略する列。どの表にもあり、関係を示さない */
const COMMON_COLUMNS = new Set(["created_at", "updated_at", "lock_no", "deleted_at"]);

const tidy = (sql) => sql.replace(/::text(\[\])?/g, "").replace(/\b(public|extensions)\./g, "");
const tidyDefault = (sql) => (sql ? tidy(sql).replace(/::[a-z_ ".]+(\([\d,]+\))?(\[\])?/g, "") : "");
const sameColumns = (a, b) => a.length === b.length && a.every((column) => b.includes(column));

/** 一意が保証される列の組。条件付きの索引と式の索引は、常に一意とは限らないため除く */
const uniqueSets = (table) => [
	...table.constraints.filter((c) => c.kind === "p" || c.kind === "u").map((c) => c.columns),
	...table.indexes.filter((i) => i.unique && !i.partial && i.columns.every(Boolean)).map((i) => i.columns),
];

/** 制約と索引を、比較と表示に使う 1 行にする。名前だけの変更は差分としない */
function rulesOf(table) {
	return [
		...table.constraints.map((c) => tidy(c.definition)),
		...table.indexes.map((i) =>
			tidy(i.definition).replace(/^CREATE (UNIQUE )?INDEX \S+ ON (?:ONLY )?\S+ USING /, "$1INDEX "),
		),
	];
}

function toColumn(table, column, entry) {
	const primary = table.constraints.find((c) => c.kind === "p")?.columns ?? [];
	const foreign = table.constraints.filter((c) => c.kind === "f");
	const isUnique = uniqueSets(table).some(
		(set) => set.length === 1 && set[0] === column.id && !primary.includes(column.id),
	);
	return {
		id: column.id,
		name: entry?.name || column.id,
		note: entry?.note ?? "",
		type: shortType(column.type),
		values: column.values,
		required: column.required,
		default: tidyDefault(column.default),
		keys: [
			primary.includes(column.id) && "PK",
			foreign.some((c) => c.columns.includes(column.id)) && "FK",
			isUnique && "一意",
		].filter(Boolean),
	};
}

const ON_DELETE = { CASCADE: "この行も削除", "SET NULL": "この項目を空にする", RESTRICT: "参照先の削除を拒否" };
function toTable(table, entry) {
	const columns = table.columns.map((column) => toColumn(table, column, entry?.columns?.[column.id]));
	const required = new Set(table.columns.filter((column) => column.required).map((column) => column.id));
	const unique = uniqueSets(table);
	return {
		id: table.id,
		name: entry?.name || table.id.split(".")[1],
		description: entry?.description ?? "",
		reason: entry?.reason ?? "",
		personalData: entry?.personalData ?? null,
		status: "same",
		columns,
		links: table.constraints
			.filter((c) => c.kind === "f")
			.map((c) => ({
				columns: c.columns,
				to: c.references,
				onDelete: ON_DELETE[c.definition.match(/ON DELETE (CASCADE|SET NULL|RESTRICT)/)?.[1]] ?? "",
				oneToOne: unique.some((set) => set.length > 0 && set.every((column) => c.columns.includes(column))),
				required: c.columns.every((column) => required.has(column)),
			})),
		rules: rulesOf(table).map((text) => ({ text })),
	};
}

/** 変更前の値を、変更した項目だけ示す */
function columnChanges(before, after) {
	const changes = [];
	const values = (column) => (column.values ? `${column.type}（${column.values.join("・")}）` : column.type);
	if (values(before) !== values(after)) changes.push(`型 ${values(before)}`);
	if (before.required !== after.required) changes.push(before.required ? "必須" : "任意");
	if (before.default !== after.default) changes.push(`初期値 ${before.default || "なし"}`);
	if (!sameColumns(before.keys, after.keys)) changes.push(`キー ${before.keys.join("・") || "なし"}`);
	return changes;
}

/** after に、before からの変更を書き込む */
function markChanges(before, after) {
	const previous = new Map(before.columns.map((column) => [column.id, column]));
	for (const column of after.columns) {
		const old = previous.get(column.id);
		if (!old) column.change = "added";
		else {
			const changes = columnChanges(old, column);
			if (changes.length) Object.assign(column, { change: "changed", before: changes.join("、") });
			previous.delete(column.id);
		}
	}
	for (const column of previous.values()) after.columns.push({ ...column, change: "removed" });
	const oldRules = new Set(before.rules.map((rule) => rule.text));
	const newRules = new Set(after.rules.map((rule) => rule.text));
	for (const rule of after.rules) if (!oldRules.has(rule.text)) rule.change = "added";
	for (const rule of before.rules)
		if (!newRules.has(rule.text)) after.rules.push({ text: rule.text, change: "removed" });

	const count = (list, change) => list.filter((item) => item.change === change).length;
	const [added, changed, removed] = ["added", "changed", "removed"].map((change) => count(after.columns, change));
	const rules = after.rules.filter((rule) => rule.change).length;
	if (!added && !changed && !removed && !rules) return;
	after.status = "changed";
	after.label = changed || removed ? "変更" : added ? "列の追加" : "制約の変更";
	after.changes = { added, changed, removed, rules };
}

/** 図の表に表示する列を選ぶ。主キー、変更した列、外部キー、ほかの列の順に入れる */
export function mainColumns(table) {
	const chosen = [];
	const put = (columns, limit) => {
		for (const column of columns) if (chosen.length < limit && !chosen.includes(column.id)) chosen.push(column.id);
	};
	const { columns } = table;
	const current = columns.filter((column) => column.change !== "removed");
	const changed = table.status === "changed" ? columns.filter((column) => column.change).slice(0, MAX_CHANGED) : [];
	const limit = Math.max(MAX_ROWS + 1, changed.length + 4);
	put(
		current.filter((column) => column.keys.includes("PK")),
		limit,
	);
	put(current.filter((column) => column.keys.includes("FK")).slice(0, MAX_FOREIGN_KEYS), limit - changed.length);
	put(changed, limit);
	put(
		current.filter((column) => !COMMON_COLUMNS.has(column.id)),
		MAX_ROWS,
	);
	return chosen;
}

/**
 * head・base: { tables, dictionary, areas, point }。base が無い場合は、現在の構造だけを示す。
 * fallback: head の時点に原本が無い場合に使う、作業中の原本
 */
export function buildModel({ head, base, fallback }) {
	const describe = (id, ...sources) => sources.map((source) => source?.dictionary?.[id]).find(Boolean);
	/** 時点によって列が異なるため、列の説明は見つかった順に補う */
	const entryOf = (id, ...sources) => {
		const entry = describe(id, ...sources);
		if (!entry) return undefined;
		const columns = Object.assign({}, ...sources.map((source) => source?.dictionary?.[id]?.columns ?? {}).reverse());
		return { ...entry, columns };
	};
	const tables = {};
	for (const [id, table] of Object.entries(head.tables)) {
		tables[id] = toTable(table, entryOf(id, head, fallback, base));
		if (!base) continue;
		if (base.tables[id]) markChanges(toTable(base.tables[id], entryOf(id, base, head, fallback)), tables[id]);
		else Object.assign(tables[id], { status: "added", label: "新規" });
	}
	for (const [id, table] of Object.entries(base?.tables ?? {}))
		if (!head.tables[id])
			tables[id] = Object.assign(toTable(table, entryOf(id, base, fallback)), { status: "removed", label: "廃止" });

	const source = head.areas ?? fallback.areas;
	const areas = placeTables(source, tables, [base?.areas, fallback.areas]);
	const all = Object.values(tables);
	const withStatus = (status) => all.filter((table) => table.status === status);
	const total = (kind) => withStatus("changed").reduce((sum, table) => sum + table.changes[kind], 0);
	return {
		mode: base ? "diff" : "current",
		points: { head: head.point, base: base?.point },
		tables,
		areas,
		logicalLinks: source.logicalLinks,
		overview: { ...source.overview, nodes: source.overview.nodes.filter((node) => tables[node.table]) },
		principles: source.principles,
		counts: {
			tables: Object.keys(head.tables).length,
			baseTables: base ? Object.keys(base.tables).length : null,
			columns: Object.values(head.tables).reduce((sum, table) => sum + table.columns.length, 0),
			links: Object.keys(head.tables).reduce((sum, id) => sum + tables[id].links.length, 0),
			personalData: Object.keys(head.tables).filter((id) => tables[id].personalData).length,
			added: withStatus("added").length,
			changed: withStatus("changed").length,
			removed: withStatus("removed").length,
			addedColumns: total("added"),
			changedColumns: total("changed"),
			removedColumns: total("removed"),
			onlyRules: withStatus("changed").filter((table) => table.label === "制約の変更").length,
		},
	};
}

/** 図ごとの表を決める。廃止した表は以前の分類の図に、分類の無い表は「未分類」に置く */
function placeTables(source, tables, others) {
	const exists = (id) => Boolean(tables[id]);
	const areas = source.areas.map((area) => ({
		...area,
		diagrams: area.diagrams.map((d) => ({ ...d, tables: d.tables.filter(exists), related: d.related.filter(exists) })),
	}));
	const drawn = new Set(areas.flatMap((area) => area.diagrams.flatMap((diagram) => diagram.tables)));
	const rest = [];
	for (const id of Object.keys(tables)) {
		if (drawn.has(id)) continue;
		const previous = others
			.flatMap((other) => other?.areas ?? [])
			.flatMap((area) => area.diagrams)
			.find((diagram) => diagram.tables.includes(id));
		const target = previous && areas.flatMap((area) => area.diagrams).find((diagram) => diagram.id === previous.id);
		if (target) target.tables.push(id);
		else rest.push(id);
	}
	const isDrawable = (area) => area.diagrams.length > 0;
	const placed = areas
		.map((area) => ({ ...area, diagrams: area.diagrams.filter((d) => d.tables.length) }))
		.filter(isDrawable);
	if (rest.length)
		placed.push({
			id: "rest",
			name: "未分類",
			description: "領域の分類を登録していない表",
			diagrams: [{ id: "z1", name: "未分類", description: "", tables: rest, related: [] }],
		});
	return placed;
}
