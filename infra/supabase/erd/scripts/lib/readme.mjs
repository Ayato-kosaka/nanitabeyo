// #2357 GitHub の画面で見る図（README.md）を作る。
import { edgesBetween } from "./layout.mjs";
import { mainColumns } from "./model.mjs";

const INTRO = `<!-- 自動生成。手で編集しない。原本（dictionary/・areas.json）を修正し、\`pnpm db:erd\` で更新する -->

# ER 図（データベースの構造）

「なに食べよ」のデータベースの表と、表の間の関係を示す。設計・開発の担当と、データの構造を確認する人が対象である。

## 見方

- 図は領域ごとに分けている。図には主な列だけを示し、\`PK\` は主キー、\`FK\` はほかの表への参照を表す。
- 線の端は、縦線 2 本が 1 件、丸と縦線が 0 または 1 件、丸と三つ又が 0 件以上を表す。線の文字は、参照に使う列である。
- 列を示していない表は、ほかの図で定義する表である。
- すべての列・説明・理由・制約は、\`pnpm db:erd\` で出力する HTML で確認する。表を選択すると詳細を表示する。

## 更新の方法

1. migration を追加・変更した PR で、[dictionary/](dictionary) に表と列の日本語名・説明・理由・個人情報の有無を書く。新しい表は [areas.json](areas.json) の図に加える。
2. \`pnpm db:erd\` を実行する。この文書と、\`infra/supabase/erd/dist/erd.html\` を更新する。
3. \`pnpm db:erd:check\` で、説明の不足と更新の漏れが無いことを確認する。PR の検査でも実行する。

個人情報の有無（\`personalData\`）は、個人の氏名・連絡先・自由記述・住所や位置・端末やネットワークの識別子を持つ表と、利用者またはお客様を識別する ID とその人の行動・選択（表示、視聴、いいね、投票、通知の設定など）を同じ行に持つ表を \`true\` とする。店舗が公開する情報、設定の説明文、担当者の ID だけの表は \`false\` とする。

定義は、migration を適用した PostgreSQL から読む。手元に PostgreSQL 16（contrib を含む）が必要である。同じ機械で起動済みのサーバーを使う場合は、\`PGHOST\`・\`PGPORT\`・\`PGUSER\` を指定する。

## 差分の出し方

\`\`\`bash
pnpm db:erd --base origin/main                  # main と、作業中のファイルの差分
pnpm db:erd --base <コミット> --head <コミット>   # 2 つの時点の差分
\`\`\`

\`infra/supabase/erd/dist/erd-diff.html\` に、新規の表・追加した列・変更・廃止を色と記号で示す。1 つのファイルで完結するため、そのまま共有できる。
`;

/** Mermaid の識別子と型に使える文字だけにする */
const entity = (id) => id.replace(".", "_");
const typeName = (type) => type.replace(/\(.*?\)/g, "").replace(/[^A-Za-z0-9_[\]]+/g, "_");
const quoted = (text) => `"${text.replace(/"/g, "'")}"`;
const physical = (id) => id.replace(/^public\./, "");

function mermaid(model, diagram) {
	const { tables } = model;
	const related = diagram.related.filter((id) => !diagram.tables.includes(id));
	const edges = edgesBetween(model, diagram.tables, related);
	const linked = new Set(edges.flatMap((edge) => [edge.from, edge.to]));
	const lines = ["erDiagram"];
	for (const id of diagram.tables) {
		const table = tables[id];
		lines.push(`  ${entity(id)}[${quoted(`${table.name}（${physical(id)}）`)}] {`);
		for (const columnId of mainColumns(table)) {
			const column = table.columns.find((item) => item.id === columnId);
			const keys = column.keys.filter((key) => key !== "一意").join(", ");
			lines.push(`    ${typeName(column.type)} ${column.id}${keys ? ` ${keys}` : ""} ${quoted(column.name)}`);
		}
		lines.push("  }");
	}
	for (const id of related.filter((item) => linked.has(item)))
		lines.push(`  ${entity(id)}[${quoted(`${tables[id].name}（${physical(id)}）`)}]`);
	for (const edge of edges) {
		const label = edge.columns
			.map((columnId) => tables[edge.to].columns.find((column) => column.id === columnId)?.name ?? columnId)
			.filter((name, i, names) => names.indexOf(name) === i);
		const shown = label.length > 2 ? `${label[0]} ほか ${label.length - 1} 項目` : label.join("・");
		const line =
			edge.kind === "logical" ? "}o..o|" : `${edge.required ? "||" : "|o"}--${edge.kind === "one" ? "o|" : "o{"}`;
		lines.push(`  ${entity(edge.from)} ${line} ${entity(edge.to)} : ${quoted(shown || "合算して対応")}`);
	}
	return ["```mermaid", ...lines, "```"].join("\n");
}

/** GitHub の見出しへのリンク。空白は - に、記号は無しになる */
const anchor = (heading) =>
	heading
		.toLowerCase()
		.replace(/[^\p{L}\p{N}\s_-]/gu, "")
		.replace(/\s/g, "-");

export function buildReadme(model) {
	const heading = (area) => `領域: ${area.name}`;
	const contents = model.areas.map((area) => {
		const count = new Set(area.diagrams.flatMap((diagram) => diagram.tables)).size;
		return `- [${area.name}](#${anchor(heading(area))})（${count} 表）: ${area.description}`;
	});
	const sections = model.areas.map((area) =>
		[
			`## ${heading(area)}`,
			`${area.description}。`,
			...area.diagrams.flatMap((diagram) =>
				[`### ${diagram.name}`, diagram.description, mermaid(model, diagram)].filter(Boolean),
			),
		].join("\n\n"),
	);
	return `${INTRO}\n## 領域の一覧\n\n${contents.join("\n")}\n\n${sections.join("\n\n")}\n`;
}
