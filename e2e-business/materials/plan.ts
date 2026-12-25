import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FEATURE_GROUPS } from "../../app-business/app/features/lp/config";
import routes from "../../app-business/app/routes";
import { SCREENS } from "../support/screens";
import { FLOWS } from "./flows";
import { OUT } from "./out-dir";
import { LEAK } from "./page-state";
import { CHAPTERS, PUBLIC_PAGE, STAGES } from "./screens";

/** 撮影する対象。run.mjs が環境変数で渡す */
const isPublicOnly = process.env.MATERIALS_PUBLIC === "1";
const only = (process.env.MATERIALS_ONLY ?? "").split(",").filter(Boolean);

type Item = { id: string; publicAs?: string };
const isAllowed = (item: Item) => !isPublicOnly || !!item.publicAs;
export const isPicked = (item: Item) => isAllowed(item) && (only.length === 0 || only.includes(item.id));

const shotsOf = (chapter: (typeof CHAPTERS)[number]) => chapter.groups.flatMap((group) => group.shots);
const SHOTS = CHAPTERS.flatMap(shotsOf);
const OMITTED = CHAPTERS.flatMap((chapter) => chapter.omitted ?? []);

type Route = { path?: string; index?: boolean; children?: Route[] };
/** app-business の全経路。画面を持たない親（layout）は、子の経路だけを数える */
const pathsOf = (list: readonly Route[], base = ""): string[] =>
	list.flatMap(({ path, children }) => {
		const full = path ? `${base}/${path}` : base;
		return children ? pathsOf(children, full) : [full || "/"];
	});
const ROUTES = pathsOf(routes);
/** URL に対応する経路。複数が該当する場合は、変わる部分（:id など）の少ない経路とする。「/*」は対応する経路が無い場合の表示である */
function routeOf(url: string): string | undefined {
	const path = url.split("?")[0]!;
	const isMatch = (route: string) => new RegExp(`^${route.replace(/:\w+/g, "[^/]+")}$`).test(path);
	const count = (route: string) => route.split(":").length;
	return ROUTES.filter((route) => route !== "/*" && isMatch(route)).sort((a, b) => count(a) - count(b))[0];
}

/** routes.ts の全経路が、撮影する画面か、理由付きで掲載しない画面のどちらか一方にあることを確認する */
function findRouteProblems(): string[] {
	const urls = SHOTS.flatMap((shot) => (shot.open.path ? [{ id: shot.id, route: routeOf(shot.open.path) }] : []));
	const shown = new Set(urls.map((item) => item.route));
	const omitted = OMITTED.flatMap((item) => item.routes ?? []);
	return [
		...urls.filter((item) => !item.route).map((item) => `routes.ts に無い URL です: ${item.id}`),
		...ROUTES.filter((route) => !shown.has(route) && !omitted.includes(route)).map(
			(route) => `掲載の有無が決まっていない画面があります: app-business ${route}`,
		),
		...omitted.filter((route) => !ROUTES.includes(route)).map((route) => `routes.ts に無い経路です: ${route}`),
		...omitted
			.filter((route) => shown.has(route))
			.map((route) => `掲載する画面を、掲載しない画面にも記載しています: ${route}`),
	];
}

/** 一覧の誤りと、掲載の漏れ。1 件でもある場合は、撮影を開始しない */
function findProblems(): string[] {
	const items = [...SHOTS, ...FLOWS];
	const ids = items.map((item) => item.id);
	const limited = new Set(SCREENS.filter((screen) => screen.features).map((screen) => screen.name));
	const live = FEATURE_GROUPS.flatMap((group) => group.features).filter((feature) => feature.status === "live");
	const grounds = new Set([PUBLIC_PAGE, ...live.map((feature) => feature.name)]);
	return [
		...ids.filter((id, at) => ids.indexOf(id) !== at).map((id) => `id が重複しています: ${id}`),
		...only.filter((id) => !ids.includes(id)).map((id) => `指定した id がありません: ${id}`),
		...SHOTS.filter((shot) => shot.stage && !STAGES.includes(shot.stage)).map(
			(shot) => `段階の名称が STAGES にありません: ${shot.id}`,
		),
		...items
			.filter((item) => item.publicAs && !grounds.has(item.publicAs))
			.map((item) => `紹介サイトで「利用できます」と掲載していない機能を、公開の対象にしています: ${item.id}`),
		...SHOTS.filter((shot) => shot.publicAs && limited.has(shot.covers ?? shot.id)).map(
			(shot) => `利用者を限定している機能を、公開の対象にしています: ${shot.id}`,
		),
		...FLOWS.filter((flow) => !CHAPTERS.some((chapter) => chapter.key === flow.chapter)).map(
			(flow) => `章がありません: ${flow.id}`,
		),
		...findRouteProblems(),
		...CHAPTERS.flatMap((chapter) => {
			const covered = shotsOf(chapter).map((shot) => shot.covers ?? shot.id);
			const rules = (chapter.omitted ?? []).flatMap((item) => item.ids ?? []);
			const isOmitted = (id: string) => rules.some((rule) => (typeof rule === "string" ? rule === id : rule.test(id)));
			return (chapter.catalog ?? [])
				.filter((id) => !covered.includes(id) && !isOmitted(id))
				.map((id) => `掲載の有無が決まっていない画面があります: ${chapter.name} ${id}`);
		}),
	];
}

/** 登録した件数と、除いた件数。資料の冒頭に記載する */
const countOf = (items: readonly Item[]) => ({
	all: items.length,
	limited: items.filter((item) => !isAllowed(item)).length,
	unselected: items.filter((item) => isAllowed(item) && !isPicked(item)).length,
});

/** 撮影の前に 1 回実行し、資料の生成と検査に使う予定（plan.json）を書き出す */
export default function plan(): void {
	const problems = findProblems();
	if (problems.length > 0) throw new Error(problems.join("\n"));
	const chapters = CHAPTERS.map(({ catalog = [], omitted = [], groups, ...chapter }) => ({
		...chapter,
		omitted: omitted.map(({ title, reason, ids = [], routes = [] }) => ({
			title,
			reason,
			count:
				routes.length +
				catalog.filter((id) => ids.some((rule) => (typeof rule === "string" ? rule === id : rule.test(id)))).length,
		})),
		groups: groups.map((group) => ({
			title: group.title,
			shots: group.shots.filter(isPicked).map(({ open: _open, on = ["pc", "phone"], ...shot }) => ({ ...shot, on })),
		})),
		flows: FLOWS.filter((flow) => flow.chapter === chapter.key && isPicked(flow)).map(
			({ open: _open, ...flow }) => flow,
		),
	}));
	const counts = { stills: countOf(SHOTS), videos: countOf(FLOWS) };
	mkdirSync(OUT, { recursive: true });
	// leak は、生成した HTML の検査（check.mjs）でも同じ規則を使用するために渡す
	const body = { isPublicOnly, counts, stages: STAGES, chapters, leak: LEAK.source };
	writeFileSync(join(OUT, "plan.json"), JSON.stringify(body, null, "\t"));
}
