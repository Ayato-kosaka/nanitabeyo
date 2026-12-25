import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SCREENS } from "../support/screens";
import { FLOWS } from "./flows";
import { OUT } from "./out-dir";
import { CHAPTERS, STAGES } from "./screens";

/** 撮影する対象。run.mjs が環境変数で渡す */
const isPublicOnly = process.env.MATERIALS_PUBLIC === "1";
const only = (process.env.MATERIALS_ONLY ?? "").split(",").filter(Boolean);

export const isPicked = (item: { id: string; isPublic?: boolean }) =>
	(!isPublicOnly || !!item.isPublic) && (only.length === 0 || only.includes(item.id));

/** 一覧の誤りと、掲載の漏れ。1 件でもある場合は、撮影を開始しない */
function findProblems(): string[] {
	const shots = CHAPTERS.flatMap((chapter) => chapter.groups.flatMap((group) => group.shots));
	const ids = [...shots, ...FLOWS].map((item) => item.id);
	const picked = [...shots, ...FLOWS].filter(isPicked);
	const limited = new Set(SCREENS.filter((screen) => screen.features).map((screen) => screen.name));
	return [
		...ids.filter((id, at) => ids.indexOf(id) !== at).map((id) => `id が重複しています: ${id}`),
		...(picked.length === 0
			? ["撮影の対象がありません。公開の対象に限定している場合は、isPublic を確認してください"]
			: []),
		...only.filter((id) => !ids.includes(id)).map((id) => `指定した id がありません: ${id}`),
		...shots
			.filter((shot) => shot.stage && !STAGES.includes(shot.stage))
			.map((shot) => `段階の名称が STAGES にありません: ${shot.id}`),
		...shots
			.filter((shot) => shot.isPublic && limited.has(shot.covers ?? shot.id))
			.map((shot) => `利用者を限定している機能を、公開の対象にしています: ${shot.id}`),
		...FLOWS.filter((flow) => !CHAPTERS.some((chapter) => chapter.key === flow.chapter)).map(
			(flow) => `章がありません: ${flow.id}`,
		),
		...CHAPTERS.flatMap((chapter) => {
			const covered = chapter.groups.flatMap((group) => group.shots.map((shot) => shot.covers ?? shot.id));
			const isOmitted = (id: string) =>
				chapter.omitted?.some((item) =>
					item.ids.some((rule) => (typeof rule === "string" ? rule === id : rule.test(id))),
				);
			return (chapter.catalog ?? [])
				.filter((id) => !covered.includes(id) && !isOmitted(id))
				.map((id) => `掲載の有無が決まっていない画面があります: ${chapter.name} ${id}`);
		}),
	];
}

/** 撮影の前に 1 回実行し、資料の生成と検査に使う予定（plan.json）を書き出す */
export default function plan(): void {
	const problems = findProblems();
	if (problems.length > 0) throw new Error(problems.join("\n"));
	const chapters = CHAPTERS.map(({ catalog: _, omitted = [], groups, ...chapter }) => ({
		...chapter,
		omitted: omitted.map(({ title, reason }) => ({ title, reason })),
		groups: groups.map((group) => ({
			title: group.title,
			shots: group.shots.filter(isPicked).map(({ open: _open, on = ["pc", "phone"], ...shot }) => ({ ...shot, on })),
		})),
		flows: FLOWS.filter((flow) => flow.chapter === chapter.key && isPicked(flow)).map(
			({ open: _open, play: _play, ...flow }) => flow,
		),
	}));
	mkdirSync(OUT, { recursive: true });
	const isPartial = only.length > 0;
	writeFileSync(
		join(OUT, "plan.json"),
		JSON.stringify({ isPublicOnly, isPartial, stages: STAGES, chapters }, null, "\t"),
	);
}
