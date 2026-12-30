// #2357 ER 図の検査の内容。コマンド（check.mjs）と試験が、同じ関数を呼び出す。
import { buildModel } from "./model.mjs";
import { buildReadme } from "./readme.mjs";
import { findSourceProblems } from "./source.mjs";

/** 不一致を、修正する場所とともに返す。readme は、コミットされている README.md の内容（無い場合は null） */
export function findProblems({ tables, point, dictionary, areas, readme }) {
	const problems = findSourceProblems(tables, dictionary, areas);
	// 原本に不足がある間は README.md も一致しないため、原因だけを示す
	if (problems.length) return problems;
	const source = { dictionary, areas };
	const expected = buildReadme(buildModel({ head: { tables, point, ...source }, fallback: source }));
	return readme === expected ? [] : ["README.md: 図が最新の定義と一致しない。pnpm db:erd を実行してコミットする"];
}
