// release-drift.mjs の自己テスト。偽の GitHub と、その場で作った git の履歴に対して最後まで流す。
//   node --test scripts/test-release-drift.mjs

import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { after, before, beforeEach } from "node:test";
import { fileURLToPath } from "node:url";

import { MARKER, SURFACES } from "./release-drift.mjs";

const SCRIPT = fileURLToPath(new URL("./release-drift.mjs", import.meta.url));
const DAY = 86_400_000;
const BOT = "github-actions[bot]";
let work, server, shas;
/** 偽の GitHub が持っているもの。runs は workflow → [{ id, sha, at, jobs }] */
let hub;

function git(...args) {
	return execFileSync("git", ["-C", work, ...args], { encoding: "utf8" }).trim();
}

function commit(path, subject, daysAgo) {
	mkdirSync(dirname(join(work, path)), { recursive: true });
	writeFileSync(join(work, path), subject);
	git("add", "-A");
	const at = new Date(Date.now() - daysAgo * DAY).toISOString();
	execFileSync("git", ["-C", work, "commit", "-q", "-m", subject], {
		env: { ...process.env, GIT_COMMITTER_DATE: at, GIT_AUTHOR_DATE: at },
	});
	return git("rev-parse", "HEAD");
}

before(async () => {
	work = mkdtempSync(join(tmpdir(), "release-drift-"));
	git("init", "-q", "-b", "main");
	git("config", "user.name", "test");
	git("config", "user.email", "test@example.invalid");
	git("config", "commit.gpgsign", "false");
	const first = commit("app-expo/a", "最初", 60);
	const web = commit("app-expo/b", "web に出ている", 40);
	commit("docs/x", "どの面にも関係ない変更", 35);
	commit("app-expo/c", "まだ web に出ていない @someone #1", 10);
	const api = commit("api/a", "API に出ている", 5);
	commit("api/b", "まだ API に出ていない", 2);
	git("update-ref", "refs/remotes/origin/main", "HEAD");
	shas = { first, web, api };

	server = http.createServer((request, response) => {
		let raw = "";
		request.on("data", (chunk) => (raw += chunk));
		request.on("end", () => {
			const { pathname } = new URL(request.url, "http://x");
			const path = pathname.replace("/repos/o/r", "");
			const body = raw && JSON.parse(raw);
			const send = (status, payload) => {
				response.writeHead(status, { "content-type": "application/json" });
				response.end(JSON.stringify(payload));
			};
			const workflow = /^\/actions\/workflows\/(.+)\/runs$/.exec(path)?.[1];
			if (workflow) {
				const runs = hub.runs[workflow];
				return runs
					? send(200, {
							workflow_runs: runs.map((run) => ({
								id: run.id,
								head_sha: run.sha,
								created_at: run.at,
								html_url: "http://run",
							})),
						})
					: send(404, {});
			}
			const run = /^\/actions\/runs\/(\d+)\/jobs$/.exec(path)?.[1];
			if (run)
				return send(200, {
					jobs: Object.values(hub.runs)
						.flat()
						.find((one) => one.id === Number(run)).jobs,
				});
			if (path === "/issues" && request.method === "GET") {
				assert.match(request.url, /creator=github-actions%5Bbot%5D/);
				return send(
					200,
					hub.issues.filter((issue) => issue.state === "open" && issue.user === BOT),
				);
			}
			hub.writes.push(`${request.method} ${path}`);
			if (path === "/issues") {
				const issue = { number: hub.issues.length + 1, state: "open", user: BOT, html_url: "http://issue", ...body };
				hub.issues.push(issue);
				return send(201, issue);
			}
			const number = Number(/^\/issues\/(\d+)/.exec(path)[1]);
			if (path.endsWith("/comments")) hub.comments.push(body.body);
			else
				Object.assign(
					hub.issues.find((issue) => issue.number === number),
					body,
				);
			send(200, {});
		});
	});
	await new Promise((done) => server.listen(0, "127.0.0.1", done));
});

after(() => {
	server.close();
	rmSync(work, { recursive: true, force: true });
});

const run = (id, sha, job, step, conclusion = "success") => ({
	id,
	sha,
	at: new Date(Date.now() - id * DAY).toISOString(),
	jobs: [{ name: job, conclusion: "failure", steps: [{ name: step, conclusion }] }],
});
const WEB = ["Firebase Hosting Deploy (production)", "🚀 Deploy to Firebase Hosting"];

beforeEach(() => {
	hub = {
		issues: [],
		comments: [],
		writes: [],
		runs: {
			"firebase-hosting-deploy.yml": [
				run(1, shas.api, "Firebase Hosting Deploy (development)", WEB[1]),
				run(2, shas.api, ...WEB, "failure"),
				run(3, shas.web, ...WEB),
			],
			"eas-update.yml": [],
			"eas-build-submit-prod.yml": [],
			"api-deploy.yml": [run(4, shas.api, "Deploy (production)", "🚦 Promote candidate")],
		},
	};
});

function drift(...args) {
	return new Promise((done) => {
		const child = spawn(process.execPath, [SCRIPT, ...args], {
			cwd: work,
			env: {
				...process.env,
				NODE_USE_ENV_PROXY: "",
				GITHUB_API_URL: `http://127.0.0.1:${server.address().port}`,
				GITHUB_REPOSITORY: "o/r",
				GITHUB_TOKEN: "t",
			},
		});
		let out = "";
		child.stdout.on("data", (chunk) => (out += chunk));
		child.stderr.on("data", (chunk) => (out += chunk));
		child.on("close", (code) => done({ code, out }));
	});
}

test("本番へ出た版だけを見る（開発へ出した回・出す step が落ちた回は飛ばし、後の確認だけ落ちた回は数える）", async () => {
	const { code, out } = await drift("--dry-run");
	assert.equal(code, 0, out);
	assert.match(
		out,
		new RegExp(`web（一般向け） \\| \\[\`${shas.web.slice(0, 8)}\`.*\\| 1 件 \\| 10 日前 \\| \\*\\*遅れ`),
	);
	assert.match(out, /\| API \| .* \| 1 件 \| 2 日前 \| 目安の内 \|/);
	assert.match(out, /\| アプリ \| まだ出していない/);
	assert.ok(!out.includes("どの面にも関係ない変更"));
	assert.deepEqual(hub.writes, []);
});

test("古さは、書いた日ではなく main に入った日から数える", async () => {
	// 書いたのは 30 日前だが、main に入ったのは今日の PR
	const main = git("rev-parse", "HEAD");
	hub.runs["api-deploy.yml"] = [run(4, main, "Deploy (production)", "🚦 Promote candidate")];
	git("checkout", "-q", "-b", "slow");
	commit("api/c", "寝かせていた変更", 30);
	git("checkout", "-q", "main");
	git("merge", "-q", "--no-ff", "-m", "寝かせていた PR を入れた", "slow");
	git("update-ref", "refs/remotes/origin/main", "HEAD");
	try {
		const { out } = await drift("--dry-run");
		assert.match(out, /\| API \| .* \| 1 件 \| 0 日前 \| 目安の内 \|/);
		assert.match(out, /寝かせていた PR を入れた/);
	} finally {
		git("reset", "-q", "--hard", main);
		git("update-ref", "refs/remotes/origin/main", main);
	}
});

test("人が始めるまでは何も書かない。偽物の Issue も書き換えない", async () => {
	hub.issues.push({ number: 1, state: "open", user: "someone", body: MARKER });
	const { code, out } = await drift();
	assert.equal(code, 0, out);
	assert.match(out, /何もしません/);
	assert.deepEqual(hub.writes, []);
});

test("始めたら 1 本を書き換え続け、新しく遅れたときだけ 1 回知らせ、閉じたら止まる", async () => {
	hub.runs["firebase-hosting-deploy.yml"] = [run(3, git("rev-parse", "origin/main"), ...WEB)];
	await drift("--start");
	assert.equal(hub.issues.length, 1);
	await drift("--start");
	assert.equal(hub.issues.length, 1, "2 本目を作らない");
	assert.deepEqual(hub.comments, [], "遅れていなければ知らせない");

	hub.runs["firebase-hosting-deploy.yml"] = [run(3, shas.web, ...WEB)];
	await drift();
	await drift();
	assert.equal(hub.comments.length, 1);
	assert.match(hub.comments[0], /web（一般向け）.*10 日前/);
	assert.ok(!hub.comments[0].includes("@"));

	hub.issues[0].state = "closed";
	hub.writes = [];
	await drift();
	assert.deepEqual(hub.writes, []);
});

test("変更の題名はコードブロックの中にだけ出る（番号や @ で通知を飛ばさない）", async () => {
	await drift("--start");
	const outside = hub.issues[0].body.replace(/```text[\s\S]*?```/g, "");
	assert.ok(hub.issues[0].body.includes("@someone #1") && !outside.includes("@someone"));
});

test("GitHub が失敗を返したら、数を出さずに落ちる", async () => {
	hub.runs["api-deploy.yml"] = [{ ...hub.runs["api-deploy.yml"][0], sha: "0".repeat(40) }];
	const { code } = await drift("--start");
	assert.notEqual(code, 0);
	assert.deepEqual(hub.writes, []);
});

test("job と step の名前が workflow と一致している", () => {
	for (const { workflow, job, step } of SURFACES.flatMap((surface) => surface.sources)) {
		const yaml = readFileSync(new URL(`../.github/workflows/${workflow}`, import.meta.url), "utf8");
		const names = [...yaml.matchAll(/^\s*(?:- )?name: (.+)$/gm)].map((match) =>
			match[1]
				.replace(/^"(.*)"$/, "$1")
				.replace(/\$\{\{ (github\.event\.)?inputs\.(target|channel) \}\}/, "production"),
		);
		assert.ok(names.includes(job), `${workflow}: ${job}`);
		if (step) assert.ok(names.includes(step), `${workflow}: ${step}`);
	}
});
