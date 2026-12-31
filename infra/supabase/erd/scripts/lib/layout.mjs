// #2357 図の配置を、出力の時点で決める。出力した HTML は配置の計算をせず、外部の読み込みも持たない。
import { mainColumns } from "./model.mjs";

/** 画面の CSS（viewer.css の .nd）と同じ寸法 */
const NODE = { width: 250, header: 50, row: 22, more: 24, bottom: 8 };
const PADDING = 16;
/** 図の横幅と高さの目安。超えた分を不利に評価する。maxWidth は、幅 1440px の画面で文字を読める大きさのまま収まる上限 */
const TARGET = { width: 1400, height: 1200, maxWidth: 1700 };

const BASE_OPTIONS = {
	"elk.algorithm": "layered",
	"elk.direction": "RIGHT",
	"elk.edgeRouting": "ORTHOGONAL",
	"elk.layered.layering.coffmanGraham.layerBound": "4",
	"elk.aspectRatio": "1.2",
	"elk.layered.spacing.nodeNodeBetweenLayers": "64",
	"elk.layered.spacing.edgeNodeBetweenLayers": "34",
	"elk.layered.spacing.edgeEdgeBetweenLayers": "12",
	"elk.spacing.nodeNode": "26",
	"elk.spacing.edgeNode": "20",
	"elk.spacing.componentComponent": "30",
	"elk.padding": `[top=${PADDING},left=${PADDING},bottom=${PADDING},right=${PADDING}]`,
};
/** 表の数と関係によって適した方式が異なるため、すべて試して最も良い配置を採用する */
const VARIANTS = ["NETWORK_SIMPLEX", "BRANDES_KOEPF", "LINEAR_SEGMENTS", "SIMPLE"].flatMap((placement) =>
	["true", "false"].flatMap((straight) =>
		["NETWORK_SIMPLEX", "TIGHT_TREE", "LONGEST_PATH", "COFFMAN_GRAHAM"].flatMap((layering) =>
			["OFF", "MULTI_EDGE"].map((wrapping) => ({
				...BASE_OPTIONS,
				"elk.layered.nodePlacement.strategy": placement,
				"elk.layered.nodePlacement.favorStraightEdges": straight,
				"elk.layered.layering.strategy": layering,
				"elk.layered.wrapping.strategy": wrapping,
			})),
		),
	),
);

const pointsOf = (edge) =>
	edge.sections.flatMap((section) => [section.startPoint, ...(section.bendPoints ?? []), section.endPoint]);
function cost(graph) {
	const lineLength = graph.edges
		.map(pointsOf)
		.flatMap((points) => points.slice(1).map((p, i) => Math.abs(p.x - points[i].x) + Math.abs(p.y - points[i].y)))
		.reduce((sum, length) => sum + length, 0);
	const wide = Math.max(0, graph.width - TARGET.width) / 400;
	const tall = Math.max(0, graph.height - TARGET.height) / 700;
	const cut = Math.max(0, graph.width - TARGET.maxWidth) / 50;
	return graph.width * graph.height * (1 + wide + tall + cut) + lineLength * 60;
}

/** 表の間の関係。同じ 2 つの表を結ぶ外部キーが複数ある場合は、1 本の線にまとめる */
export function edgesBetween(model, full, related) {
	const shown = new Set([...full, ...related]);
	const drawn = new Set(full);
	const edges = new Map();
	for (const id of shown)
		for (const link of model.tables[id].links) {
			if (!shown.has(link.to) || link.to === id || (!drawn.has(id) && !drawn.has(link.to))) continue;
			const key = `${link.to}>${id}`;
			const found = edges.get(key);
			if (found) found.columns.push(...link.columns);
			else
				edges.set(key, {
					id: key,
					from: link.to,
					to: id,
					kind: link.oneToOne ? "one" : "many",
					required: link.required,
					columns: [...link.columns],
				});
		}
	for (const link of model.logicalLinks)
		if (drawn.has(link.from) && drawn.has(link.to))
			edges.set(`logical:${link.from}>${link.to}`, {
				id: `logical:${link.from}>${link.to}`,
				from: link.from,
				to: link.to,
				kind: "logical",
				required: false,
				columns: [],
			});
	return [...edges.values()];
}

async function layoutDiagram(elk, model, full, related) {
	const edges = edgesBetween(model, full, related);
	const linked = new Set(edges.flatMap((edge) => [edge.from, edge.to]));
	const rows = Object.fromEntries(full.map((id) => [id, mainColumns(model.tables[id])]));
	const height = (id) => {
		if (!rows[id]) return NODE.header;
		const more = model.tables[id].columns.length > rows[id].length ? NODE.more : 0;
		return NODE.header + rows[id].length * NODE.row + more + NODE.bottom;
	};
	const graph = {
		id: "root",
		children: [...full, ...related.filter((id) => linked.has(id))].map((id) => ({
			id,
			width: NODE.width,
			height: height(id),
		})),
		edges: edges.map((edge) => ({ id: edge.id, sources: [edge.from], targets: [edge.to] })),
	};
	let best;
	for (const layoutOptions of VARIANTS) {
		let result;
		try {
			result = await elk.layout({ ...structuredClone(graph), layoutOptions });
		} catch {
			continue; // 方式によっては、この図の形を扱えない
		}
		const score = cost(result);
		if (!best || score < best.score) best = { score, result };
	}
	if (!best) throw new Error(`図を配置できない: ${full.join(", ")}`);
	const byId = new Map(edges.map((edge) => [edge.id, edge]));
	const round = (value) => Math.round(value * 2) / 2;
	return {
		width: Math.ceil(best.result.width),
		height: Math.ceil(best.result.height),
		nodes: best.result.children.map(({ id, x, y, height }) => ({
			table: id,
			x: Math.round(x),
			y: Math.round(y),
			height,
			rows: rows[id],
		})),
		edges: best.result.edges.map((edge) => {
			const { from, to, kind, required } = byId.get(edge.id);
			return { from, to, kind, required, points: pointsOf(edge).map((p) => [round(p.x), round(p.y)]) };
		}),
	};
}

/** すべての図の配置を加える。差分の場合は、変更した表だけの図（changed）も作る */
export async function addLayouts(model) {
	const { default: ELK } = await import("elkjs/lib/elk.bundled.js");
	const elk = new ELK();
	const isChanged = (id) => model.tables[id].status !== "same";
	for (const diagram of model.areas.flatMap((area) => area.diagrams)) {
		diagram.all = await layoutDiagram(elk, model, diagram.tables, without(diagram.related, diagram.tables));
		if (model.mode !== "diff") continue;
		const changed = diagram.tables.filter(isChanged);
		if (changed.length === diagram.tables.length) diagram.changed = diagram.all;
		else if (changed.length)
			diagram.changed = await layoutDiagram(
				elk,
				model,
				changed,
				without([...diagram.tables, ...diagram.related], changed),
			);
	}
	return model;
}
const without = (list, removed) => [...new Set(list)].filter((id) => !removed.includes(id));
