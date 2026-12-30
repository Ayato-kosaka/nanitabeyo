// #2357 図を 1 つの HTML にまとめる。画面の部品は viewer/ に置き、ここでは埋め込むだけとする。
import { readFileSync } from "node:fs";

const viewer = (name) => readFileSync(new URL(`../viewer/${name}`, import.meta.url), "utf8");
const escapeHtml = (text) =>
	text.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

const pointLabel = (point) => `${point.hash}（${point.date}）${point.edited ? "と、コミット前の migration " : ""}`;

export function buildPage(model) {
	const { counts, points, mode } = model;
	const isDiff = mode === "diff";
	const title = isDiff ? "DB の変更点（ER 図）" : "DB の構造（ER 図）";
	const changedDetail = [
		counts.addedColumns && `列の追加 ${counts.addedColumns}`,
		counts.changedColumns && `型などの変更 ${counts.changedColumns}`,
		counts.removedColumns && `列の廃止 ${counts.removedColumns}`,
		counts.onlyRules && `制約だけの変更 ${counts.onlyRules} 表`,
	].filter(Boolean);
	const figures = isDiff
		? [
				[`${counts.baseTables} → ${counts.tables} 表`, "変更前と変更後の表の数"],
				[`${counts.added} 表`, "新規の表"],
				[`${counts.changed} 表`, `変更した既存の表${changedDetail.length ? `（${changedDetail.join("・")}）` : ""}`],
				[`${counts.removed} 表・${counts.removedColumns} 列`, "廃止した表と列"],
			]
		: [
				[`${counts.tables} 表`, "表の数"],
				[`${counts.columns} 列`, "列の数"],
				[`${counts.links} 件`, "表の間の参照（外部キー）"],
				[`${counts.personalData} 表`, "個人情報を含む表"],
			];
	const lead = isDiff
		? `<b>変更前</b>は ${pointLabel(points.base)}、<b>変更後</b>は ${pointLabel(points.head)}の定義です。migration は、変更前が ${points.base.lastMigration}、変更後が ${points.head.lastMigration} までです。`
		: `${pointLabel(points.head)}の定義です。migration は ${points.head.lastMigration} までです。`;
	const summary = isDiff
		? "データベースの 2 つの時点の差分。新規の表、追加した列、変更、廃止を示し、表を選択すると項目・型・参照先・理由を表示する。"
		: "データベースの表と関係。概念 ER 図から領域ごとの詳細 ER 図へ移動し、表を選択すると項目・型・参照先・理由を表示する。";
	// </script> と、HTML のコメントの開始が、データの途中で解釈されないようにする
	const data = JSON.stringify(model).replace(/</g, "\\u003c");
	return `<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="utf-8">
<title>${title}</title>
<meta name="description" content="${escapeHtml(summary)}">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex">
<style>
${viewer("viewer.css")}</style>
</head>
<body>
<header class="w">
<p class="k">なに食べよ　設計資料　${points.head.date}</p>
<h1>${title}</h1>
<div class="kpi">${figures.map(([value, label]) => `<div><b>${value}</b><span>${label}</span></div>`).join("")}</div>
<p class="lead">${lead}</p>
</header>
<nav aria-label="領域"><div class="w" id="nav"></div></nav>
<main class="w" id="main"></main>
<dialog class="dr" id="dr" aria-label="表の詳細">
<div class="tp"><button type="button" id="bk" hidden>前の表に戻る</button><button type="button" id="cl">閉じる</button></div>
<div class="in" id="in"></div>
</dialog>
<script>window.ERD=${data}</script>
<script>
${viewer("viewer.js")}</script>
</body>
</html>
`;
}
