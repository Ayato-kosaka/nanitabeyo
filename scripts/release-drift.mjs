// #2208 本番に出ている版と main の差を測り、1 本の Issue に書く。
//
//   node scripts/release-drift.mjs --dry-run    測って表示するだけ（Issue に触らない）
//   node scripts/release-drift.mjs --start      Issue を作って始める（あれば書き換える）
//   node scripts/release-drift.mjs              Issue が開いているときだけ書き換える（毎日の実行）
//
//   環境変数: GITHUB_TOKEN / GITHUB_REPOSITORY。main までの全履歴が要る（checkout は fetch-depth: 0）
//
// 【設計】
// - 比べる相手はブランチの先頭ではなく **実際に出た版**。ブランチだけ進めて配信を忘れた形も拾うため。
//   run 全体の成否ではなく «出す step» の成否で見る（出した後の確認だけ落ちた回も、本番には出ている）
// - 古さは «main に入った日» から数える。書いた日で数えると、長く寝かせた PR を入れた当日に «遅れ» になる
// - 始めるのは人。止めるのも人（Issue を閉じれば止まる）。勝手に作り直さない
// - DB（migration）の遅れは載せない。本番へ当てる時期はオーナーが決めるもので、ここから催促しない（CLAUDE.md）
// - 変更の題名はコードブロックに入れる。地の文に書くと、題名の中の番号や @ が毎日あちこちへ通知を飛ばす

import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

export const MARKER = "<!-- release-drift -->";
const TITLE = "本番にまだ出ていない変更（毎日 1 回、自動で書き換わる）";
const LISTED = 15;

/** 出す step の名前は workflow の側と一致していること（test-release-drift.mjs が突き合わせる） */
export const SURFACES = [
	{
		key: "web",
		label: "web（一般向け）",
		paths: ["app-expo", "shared"],
		days: 7,
		sources: [
			{
				workflow: "firebase-hosting-deploy.yml",
				job: "Firebase Hosting Deploy (production)",
				step: "🚀 Deploy to Firebase Hosting",
			},
		],
	},
	{
		key: "app",
		label: "アプリ",
		paths: ["app-expo", "shared"],
		days: 14,
		sources: [
			{
				workflow: "eas-update.yml",
				job: "EAS Update (production)",
				step: "📤 EAS Update to selected channel",
			},
			// ストアへ送った版。審査で止まっていることはあるが、送った中身は人の手番に移っている
			{ workflow: "eas-build-submit-prod.yml", job: "EAS Build and Submit (Prod)" },
		],
	},
	{
		key: "api",
		label: "API",
		paths: ["api", "shared"],
		days: 7,
		sources: [{ workflow: "api-deploy.yml", job: "Deploy (production)", step: "🚦 Promote candidate" }],
	},
	{
		key: "business-web",
		label: "店向けの web",
		paths: ["app-business", "shared"],
		days: 3,
		sources: [
			{
				workflow: "business-web-deploy.yml",
				job: "Business Web Deploy (production)",
				step: "Firebase Hosting へ出す",
			},
		],
	},
];

function github(repo, token) {
	const base = `${process.env.GITHUB_API_URL ?? "https://api.github.com"}/repos/${repo}`;
	return async (path, { method = "GET", body } = {}) => {
		const response = await fetch(`${base}${path}`, {
			method,
			headers: {
				authorization: `Bearer ${token}`,
				accept: "application/vnd.github+json",
				"x-github-api-version": "2022-11-28",
			},
			body: body && JSON.stringify(body),
		});
		if (response.status === 404 && method === "GET") return null;
		if (!response.ok) throw new Error(`GitHub API ${method} ${path} → ${response.status}`);
		return response.json();
	};
}

/** その面を最後に本番へ出した run。1 度も出していなければ null */
async function lastDeploy(api, { sources }) {
	const found = [];
	for (const { workflow, job, step } of sources) {
		// workflow がまだ main に無い間は 404（= 1 度も出していない）
		const list = await api(`/actions/workflows/${workflow}/runs?status=completed&per_page=60`);
		for (const run of list?.workflow_runs ?? []) {
			const { jobs } = await api(`/actions/runs/${run.id}/jobs?per_page=50`);
			const target = jobs.find((one) => one.name === job);
			const done = step ? target?.steps?.find((one) => one.name === step) : target;
			if (done?.conclusion !== "success") continue;
			found.push({ sha: run.head_sha, at: run.created_at, url: run.html_url });
			break;
		}
	}
	return found.sort((a, b) => b.at.localeCompare(a.at))[0] ?? null;
}

const git = (...args) => execFileSync("git", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }).trim();

/** main に入ったのに `sha` に入っていない変更を、main に入った順の新しい方から返す */
function unshipped(sha, main, paths) {
	try {
		git("cat-file", "-e", `${sha}^{commit}`);
	} catch {
		git("fetch", "--quiet", "origin", sha); // 出したあとでブランチが消えた版
	}
	const log = git("log", "--first-parent", "--format=%ct %s", `${sha}..${main}`, "--", ...paths);
	return log
		? log.split("\n").map((line) => ({
				at: Number(line.slice(0, line.indexOf(" "))) * 1000,
				subject: line.slice(line.indexOf(" ") + 1),
			}))
		: [];
}

export async function measure(api, { main = "origin/main", now = Date.now() } = {}) {
	const rows = [];
	for (const surface of SURFACES) {
		const deployed = await lastDeploy(api, surface);
		const changes = deployed ? unshipped(deployed.sha, main, surface.paths) : [];
		const oldest = changes.length ? Math.floor((now - Math.min(...changes.map((one) => one.at))) / 86_400_000) : 0;
		rows.push({ ...surface, deployed, changes, oldest, late: oldest > surface.days });
	}
	return rows;
}

export function render(rows, { mainSha, now = Date.now() }) {
	const lines = [
		MARKER,
		`本番に出ている版と main（\`${mainSha.slice(0, 8)}\`）の差。毎日この本文を書き換える。**この Issue を閉じると止まる。**`,
		`最後に測った時刻: ${new Date(now).toISOString().slice(0, 16).replace("T", " ")} UTC`,
		"",
		"| 面 | 本番に出ている版 | 出した日 | まだ出ていない変更 | いちばん古い変更 | 状態 |",
		"| --- | --- | --- | --- | --- | --- |",
	];
	for (const { label, deployed, changes, oldest, late, days } of rows) {
		lines.push(
			deployed
				? `| ${label} | [\`${deployed.sha.slice(0, 8)}\`](${deployed.url}) | ${deployed.at.slice(0, 10)} | ${changes.length} 件 | ${
						changes.length ? `${oldest} 日前` : "—"
					} | ${late ? `**遅れ**（目安 ${days} 日）` : "目安の内"} |`
				: `| ${label} | まだ出していない | — | — | — | — |`,
		);
	}
	for (const { label, changes } of rows) {
		if (changes.length === 0) continue;
		const shown = changes.slice(0, LISTED).map((one) => one.subject.replaceAll("```", "'''"));
		const rest = changes.length - shown.length;
		lines.push(
			"",
			`<details><summary>${label}: まだ出ていない変更（新しい順）</summary>`,
			"",
			"```text",
			...shown,
			...(rest > 0 ? [`… ほか ${rest} 件`] : []),
			"```",
			"",
			"</details>",
		);
	}
	lines.push(
		"",
		"どこから出すか: [docs/specs/deploy-branches.md](https://github.com/Ayato-kosaka/nanitabeyo/blob/main/docs/specs/deploy-branches.md)",
		`<!-- late:${rows
			.filter((row) => row.late)
			.map((row) => row.key)
			.join(",")} -->`,
	);
	return lines.join("\n");
}

/** 自分が作った開いている Issue。識別用のコメントだけで探すと、公開リポジトリなので誰でも偽物を置ける */
async function findIssue(api) {
	const issues = await api("/issues?state=open&creator=github-actions%5Bbot%5D&per_page=100");
	return issues.find((issue) => !issue.pull_request && issue.body?.startsWith(MARKER)) ?? null;
}

export async function publish(api, rows, body, { start }) {
	const issue = await findIssue(api);
	if (!issue) {
		if (!start) return "Issue が開いていないので何もしません（始めるときは手で start を付けて起動する）";
		const created = await api("/issues", { method: "POST", body: { title: TITLE, body } });
		return `作りました: ${created.html_url}`;
	}
	await api(`/issues/${issue.number}`, { method: "PATCH", body: { body } });

	// 毎日は知らせない。目安を «新しく» 超えた面が出たときに 1 回だけ
	const before = new Set((/<!-- late:(\S*) -->/.exec(issue.body)?.[1] ?? "").split(","));
	const crossed = rows.filter((row) => row.late && !before.has(row.key));
	if (crossed.length > 0) {
		const text = crossed.map(
			(row) =>
				`- **${row.label}**: ${row.oldest} 日前に main へ入った変更が、まだ本番に出ていない（目安 ${row.days} 日）`,
		);
		await api(`/issues/${issue.number}/comments`, { method: "POST", body: { body: text.join("\n") } });
	}
	return `書き換えました: ${issue.html_url}（新しく遅れた面 ${crossed.length}）`;
}

async function main(argv) {
	const token = process.env.GITHUB_TOKEN;
	const repo = process.env.GITHUB_REPOSITORY;
	if (!token || !repo) throw new Error("GITHUB_TOKEN と GITHUB_REPOSITORY が要ります");
	if (git("rev-parse", "--is-shallow-repository") === "true") {
		throw new Error("履歴が途中までしか無いので、差を正しく数えられません（fetch-depth: 0 で取り直す）");
	}
	const api = github(repo, token);
	const rows = await measure(api);
	const body = render(rows, { mainSha: git("rev-parse", "origin/main") });
	console.log(body);
	if (!argv.includes("--dry-run"))
		console.log(`\n${await publish(api, rows, body, { start: argv.includes("--start") })}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	main(process.argv.slice(2)).catch((error) => {
		console.error(`::error::${error.message}`);
		process.exitCode = 1;
	});
}
