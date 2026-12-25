// 委譲票・起動スクリプト・PR・チケット・提出資料・指示書・フック・画面の計測の試験。
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { checkApproval } from "../lib/approval.mjs";
import { KINDS, PRINCIPLES, checkBrief, withDefaults } from "../lib/brief.mjs";
import { DECIDED, checkDecidedMap, decidedRows, matchDecided } from "../lib/decided.mjs";
import { saysYes } from "../lib/github.mjs";
import { checkInstructions } from "../lib/instructions.mjs";
import { checkPr, findPaidApi } from "../lib/pr.mjs";
import { checkReport, screensOf } from "../lib/report.mjs";
import { RULES, checkMetrics } from "../lib/screen.mjs";
import { checkNotice, findPrivateInDiff, findStyle } from "../lib/text.mjs";
import { checkClose, checkLedger, checkTicket } from "../lib/ticket.mjs";
import { answers, change, cli, fakeGh, fix, has, read, respond, root, runFlow, save, tmp } from "./helpers.mjs";

const data = (over = {}) => ({
	kind: "機能・データ",
	issue: 20,
	parent: 2232,
	goal: "店舗が登録した料理の写真を、料理から店舗を探す画面に表示する",
	owner_text: [{ id: "D-1", text: "メニューの写真を統合する" }],
	narrowing: "なし",
	keep: ["既存の投稿の表示"],
	data_flow: [{ item: "料理の写真", input: "メニューの編集", store: "dish_media", display: "店舗の提案、店舗詳細" }],
	acceptance: { behavior: "登録した写真が表示される" },
	prior_decisions: { tickets: "「dish_media」で検索し、#2246 を確認した", drive: "該当する資料は無い" },
	workdir: "/w/20",
	...over,
});
const bug = (over = {}) => ({
	kind: "不具合",
	issue: 30,
	goal: "保存に失敗したときに、理由を表示する",
	acceptance: { behavior: "理由が表示される" },
	reproduction: "圏外で保存を押す",
	environment: "iOS シミュレーター",
	workdir: "/w/30",
	...over,
});
const rollout = (over = {}) =>
	change({
		stage: "rollout",
		approved_sample: {
			image: "/p/ok.png",
			record: "https://github.com/Ayato-kosaka/nanitabeyo/issues/2235#issuecomment-1",
		},
		...over,
	});

test("委譲票: 種別ごとに、必要な項目がそろったものは合格する", () => {
	for (const b of [
		change(),
		rollout(),
		fix(),
		data(),
		bug(),
		{ kind: "運用", issue: 40, goal: "CI の実行時間を短縮する", acceptance: { behavior: "結果が変わらない" } },
	])
		assert.deepEqual(checkBrief(b), [], b.kind);
});
test("委譲票: 必須の項目の欠落を、1 つずつ検出する", () => {
	const cases = [
		[
			change,
			[
				"issue",
				"parent",
				"owner_text",
				"narrowing",
				"keep",
				"baseline",
				"reference_images",
				"reference_links",
				"prior_decisions",
				"acceptance",
				"workdir",
				"screens",
				"stage",
				"surface",
				"goal",
			],
		],
		[fix, ["issue", "basis", "baseline", "acceptance", "workdir", "surface", "goal"]],
		[data, ["issue", "parent", "owner_text", "keep", "data_flow", "acceptance", "prior_decisions", "workdir", "goal"]],
		[bug, ["issue", "goal", "acceptance", "reproduction", "environment", "workdir"]],
	];
	for (const [make, keys] of cases)
		for (const key of keys) {
			const b = make();
			delete b[key];
			assert.ok(checkBrief(b).length > 0, `${b.kind}: ${key} の欠落を検出しない`);
		}
});
test("委譲票: 既存の決定の確認は、チケットと Google ドライブの両方を必須とする", () => {
	has(
		checkBrief(change({ prior_decisions: { tickets: "「店舗詳細」で検索し、#2232 を確認した" } })),
		"prior_decisions",
	);
	has(checkBrief(change({ prior_decisions: { drive: "該当する資料は無い" } })), "prior_decisions");
});
test("委譲票: 画面の修正でも、基準画面を使う場合は参考にした画面のリンクを必須とする", () => {
	has(checkBrief(fix({ reference_images: ["/p/ref.png"] })), "reference_links");
	assert.deepEqual(
		checkBrief(fix({ reference_images: ["/p/ref.png"], reference_links: ["https://example.com/screen"] })),
		[],
	);
});
test("委譲票: 画面群ごとの原則の既定値は、CLAUDE.md の表の「適用」と一致する", () => {
	const names = { consumer: "一般向けアプリ", business: "店舗管理画面", analytics: "分析", site: "サイト" };
	const rows = [...read("CLAUDE.md").matchAll(/^\| (P\d+) \|.*\| ([^|]+) \|$/gm)].map((m) => [m[1], m[2]]);
	assert.equal(rows.length, 11);
	for (const [surface, name] of Object.entries(names))
		assert.deepEqual(
			PRINCIPLES[surface],
			rows.filter(([, target]) => target.includes("全画面") || target.includes(name)).map(([no]) => no),
			surface,
		);
});
test("委譲票: 作成者は、自分の成果物を判定しない", () => has(checkBrief(change({ judge: ["ui-designer"] })), "判定"));
test("委譲票: 画像と規則のファイルが存在しない場合は不合格とし、--print は既定値を表示する", () => {
	const missing = cli("check-brief.mjs", [save("b.json", change())]);
	assert.equal(missing.status, 1);
	assert.match(missing.out, /画像が存在しない/);
	const ok = cli("check-brief.mjs", [save("c.json", bug()), "--print"]);
	assert.equal(ok.status, 0, ok.out);
	assert.equal(JSON.parse(ok.out).role, withDefaults(bug()).role);
});

test("起動スクリプト: 検査の範囲は lib/brief.mjs と、見直しの回数は CLAUDE.md と一致する", () => {
	assert.equal(cli("sync-workflows.mjs", ["--check"]).status, 0);
	const flow = read(".claude/workflows/screen-change.js");
	const times = Number(flow.match(/REDESIGN_AFTER = (\d+)/)[1]);
	assert.match(read("CLAUDE.md"), new RegExp(`判定が ${times} 回続けて不合格`));
	const [look, screen] = read(".claude/agents/design-judge.md").split("## 変更前と変更後の比較");
	for (const [name, section] of [
		["LOOK", look],
		["ITEMS", screen],
	])
		for (const item of flow.match(new RegExp(`const ${name} = \\[(.+)\\]`))[1].match(/"([^"]+)"/g))
			assert.ok(section.includes(`| ${item.slice(1, -1)} |`), `design-judge.md に項目 ${item} が無い`);
	const value = (name) => Number(flow.match(new RegExp(`const ${name} = ([\\d.]+)`))[1]);
	assert.equal(value("COLOR_FIRST"), RULES.site.colorFirst);
	const skill = read(".claude/skills/screen-design/SKILL.md");
	assert.ok(skill.includes(`6 項目中 ${value("LOST_ITEMS")} 項目以上で劣る基準画面が ${value("LOST_SCREENS")} 枚以上`));
	assert.ok(skill.includes(`最初の画面で ${value("COLOR_FIRST") * 100}% 以上`));
	for (const no of Object.values(PRINCIPLES).flat()) assert.match(flow, new RegExp(`\\t${no}: "`));
});
test("起動スクリプト: 不足のある委譲票では、担当を 1 件も起動しない", async () => {
	const calls = [];
	await assert.rejects(
		runFlow({ mode: "sample", repo: "/r", briefs: [change({ owner_text: undefined })] }, (t) => calls.push(t)),
		/owner_text/,
	);
	await assert.rejects(
		runFlow({ mode: "sample", repo: "/r", briefs: [change(), change({ issue: 2236 })] }, (t) => calls.push(t)),
		/1 つの画面群につき 1 画面/,
	);
	await assert.rejects(
		runFlow({ mode: "sample", repo: "/r", briefs: [data()] }, (t) => calls.push(t)),
		/画面の変更/,
	);
	await assert.rejects(
		runFlow({ mode: "rollout", repo: "/r", briefs: [change()] }, (t) => calls.push(t)),
		/段階/,
	);
	assert.equal(calls.length, 0);
});
test("起動スクリプト: args が文字列でも動作する", async () => {
	assert.deepEqual((await runFlow(JSON.stringify({ mode: "sample", repo: "/r", briefs: [change()] }))).result.passed, [
		2235,
	]);
});
test("起動スクリプト: 審査の差し戻しと、画像を開いていない成果は、次の工程に進まない", async () => {
	const back = await runFlow(
		{ mode: "sample", repo: "/r", briefs: [change()] },
		respond({ audit: { verdict: "差し戻し", problems: ["P3 と矛盾"], evidence: [] } }),
	);
	assert.equal(back.result.results[0].status, "委譲票の差し戻し");
	assert.equal(back.calls.length, 1);
	const made = { ...answers.made, preflight: { ...answers.made.preflight, images_opened: ["/p/before.png"] } };
	const closed = await runFlow({ mode: "sample", repo: "/r", rounds: 1, briefs: [change()] }, respond({ made }));
	assert.equal(closed.result.results[0].status, "不合格");
	assert.ok(!closed.types.includes("design-judge"));
});
test("起動スクリプト: 判定役に、作成者の説明と、変更後の画像がどちらかを伝えない", async () => {
	const { calls } = await runFlow(
		{ mode: "sample", repo: "/r", briefs: [change()] },
		respond({ made: { ...answers.made, remaining: ["作成者の説明"] } }),
	);
	const judges = calls.filter((c) => c.agentType === "design-judge");
	assert.equal(judges.length, 3);
	for (const c of judges) assert.ok(!c.prompt.includes("作成者の説明"));
	for (const c of judges.filter((c) => c.label.includes("基準")))
		assert.ok(!/変更後|本番|\/p\/ref\.png|\/p\/after\.png/.test(c.prompt), c.prompt);
	assert.match(judges.find((c) => c.label.includes("変更前")).prompt, /- P3: 主役は料理の写真・動画/);
});
test("起動スクリプト: 失われた要素が 1 件でもある場合は合格としない", async () => {
	const { result } = await runFlow(
		{ mode: "sample", repo: "/r", rounds: 1, briefs: [change()] },
		respond({ before: answers.before({ lost: ["営業時間の折りたたみ"] }) }),
	);
	assert.deepEqual(result.passed, []);
	has(result.results[0].reasons, "失われた要素");
});
test("起動スクリプト: 見本の合格では、参考にした画面のリンクを含む非公開のページの提出を次の作業とする", async () => {
	const { result } = await runFlow({ mode: "sample", repo: "/r", briefs: [change()] });
	assert.deepEqual(result.results[0].page.参考にした画面, change().reference_links);
	assert.match(result.next, /非公開のページ/);
});
test("起動スクリプト: 展開では、指示の漏れと操作の照合に合格した場合だけ合格とする", async () => {
	const args = { mode: "rollout", repo: "/r", briefs: [rollout()] };
	const ok = await runFlow(args);
	assert.deepEqual(ok.result.passed, [2235]);
	assert.ok(["spec-gap-reviewer", "journey-critic"].every((t) => ok.types.includes(t)));
	assert.ok(ok.calls.some((c) => c.agentType === "design-judge" && c.prompt.includes("/p/ok.png")));
	assert.deepEqual(
		(await runFlow(args, respond({ gap: { ...answers.gap, missing: ["表示側が無い"] } }))).result.passed,
		[],
	);
	assert.deepEqual(
		(await runFlow(args, respond({ journey: { ...answers.journey, completed: false } }))).result.passed,
		[],
	);
});

const sha = "0123456789abcdef0123456789abcdef01234567";
const img = (n) => `https://raw.githubusercontent.com/o/r/${sha}/docs/evidence/10/${n}.png`;
const child = (kind, over = {}) => ({
	number: 10,
	state: "open",
	parent: { number: 1 },
	body: `- 種別: ${kind}\n\n## 受け入れ条件\n\n- [ ] a`,
	...over,
});
const fixPr = `- 子チケット: #10\n- 変更の種類: 画面の修正\n- 根拠のチケット: #1671\n- デザインの判定: 10-2 合格\n\n## 利用者に見える変化\n\n検索欄の高さを合格済みの見本に戻した\n\n## 変更前\n\n![a](${img("a")})\n\n## 変更後\n\n![b](${img("b")})\n\n## 確認した結果\n\n- 入力できる: ${img("b")}\n`;
const screen = [{ status: "M", path: "app-expo/features/search/SearchField.tsx" }];
const pr = (body, files = screen, over = {}) =>
	checkPr({ owner: "Ayato-kosaka", body, files, child: child("画面の修正"), ...over });

test("PR: 記載の不足を検出する", () => {
	assert.deepEqual(pr(fixPr), []);
	assert.deepEqual(pr(fixPr.replaceAll("\n", "\r\n")), []);
	const published = "https://storage.googleapis.com/nanitabeyo-public/e2e-evidence/o/r/runs/123/shots/b.png";
	assert.deepEqual(pr(fixPr.replaceAll(img("b"), published)), []);
	has(checkPr({ body: "", files: [] }), "子チケット");
	has(pr(fixPr, screen, { child: child("画面の修正", { parent: null }) }), "親チケットが無い");
	has(pr(fixPr, screen, { child: child("運用") }), "一致しない");
	has(pr(fixPr.replace(img("a"), "")), "変更前");
	has(pr(fixPr.replaceAll(sha, "main")), "変更後");
	has(pr(fixPr.replace(`入力できる: ${img("b")}`, "入力できる")), "証拠の URL");
	has(pr(fixPr.replace("10-2 合格", "999-2 合格")), "デザインの判定");
	has(pr(fixPr.replace("- 根拠のチケット: #1671\n", "")), "根拠のチケット");
	has(pr(fixPr, [...screen, { status: "M", path: "app-business/app/routes/console/ledger.tsx" }]), "複数の画面群");
	has(pr(fixPr, [{ status: "M", path: "app-expo/components/Button.tsx" }]), "利用箇所");
	has(pr(fixPr, [{ status: "D", path: "app-expo/features/settings/Notice.tsx" }]), "移設の対応表");
	has(pr(fixPr, [...screen, { status: "A", path: "infra/supabase/migrations/x.sql" }]), "機能・データ");
});
test("PR: 雛形のコメントだけを残した本文は不合格になる", () => {
	const template = read(".github/PULL_REQUEST_TEMPLATE.md");
	for (const word of ["子チケット", "変更の種類", "利用者に見える変化"])
		has(checkPr({ body: template, files: screen }), word);
});
test("PR: 不具合は、原因・同じ型の検索・再現する試験を必須とする", () => {
	const body =
		"- 子チケット: #10\n- 変更の種類: 不具合\n\n## 利用者に見える変化\n\n無し。計算の結果だけを修正した\n\n## 確認した結果\n\n- 合計が一致する: https://github.com/o/r/actions/runs/1\n";
	const files = [{ status: "M", path: "api/src/core/total.ts" }];
	const run = (b, f = files) => checkPr({ body: b, files: f, child: child("不具合") });
	for (const word of ["原因", "同じ型の検索", "試験", "利用箇所"]) has(run(body), word);
	assert.deepEqual(
		run(`${body}\n## 原因\n\n端数の処理\n\n## 同じ型の検索\n\n該当 1 件、非該当 3 件\n\n## 利用箇所\n\n合計の表示\n`, [
			...files,
			{ status: "M", path: "api/src/core/total.spec.ts" },
		]),
		[],
	);
});
test("PR: 見た目に関わる行を変更した「無し」には、変更前後の画像を必須とする", () => {
	const body = "- 子チケット: #10\n- 変更の種類: 運用\n\n## 利用者に見える変化\n\n無し。部品の名称だけを変更した\n";
	const run = (patch) => checkPr({ body, files: [{ ...screen[0], patch }], child: child("運用") });
	assert.deepEqual(run("-import { a } from './a';\n+import { b as a } from './b';"), []);
	has(run("+\t<View style={{ padding: 8 }} />"), "変更前");
	has(run('+const title = "予約する";'), "変更前");
});
test("PR: コマンドは、差分・子チケット・根拠のチケット・オーナーのコメントを取得して照合する", () => {
	const dir = mkdtempSync(path.join(tmp, "pr-"));
	const git = (...a) =>
		spawnSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.com", ...a], { encoding: "utf8" });
	const put = (f, text) => (
		mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }),
		writeFileSync(path.join(dir, f), text)
	);
	git("init", "-q", "-b", "main");
	put("app-expo/features/search/SearchField.tsx", "export const a = 1;\n");
	git("add", ".");
	git("commit", "-q", "-m", "a");
	git("checkout", "-q", "-b", "work");
	put("app-expo/features/search/SearchField.tsx", "export const a = <View style={{ height: 44 }} />;\n");
	git("commit", "-qam", "b");
	const comments = (app, at) => [
		[
			"GET",
			"issues/comments/1$",
			{
				user: { login: "github-actions[bot]" },
				performed_via_github_app: { slug: "github-actions" },
				created_at: "2026-12-25T01:00:00Z",
				body: "合否 <!-- notify-owner:a -->",
			},
		],
		[
			"GET",
			"issues/comments/2$",
			{ user: { login: "Ayato-kosaka" }, performed_via_github_app: app, created_at: at, body: "合格です" },
		],
	];
	const run = (kind, body, extra = []) => {
		const gh = fakeGh([
			["GET", "issues/10$", { number: 10, id: 1, state: "open", title: "t", body: child(kind).body }],
			["GET", "issues/10/parent$", { number: 1 }],
			["GET", "issues/1671$", { number: 1671 }],
			...extra,
		]);
		return cli(
			"assert-pr-body.mjs",
			[save("pr.md", body)],
			{ ...gh.env, BASE: "main", HEAD: "work", CONFIDENTIAL_TERMS: "エクサンプル" },
			dir,
		);
	};
	const ok = run("画面の修正", fixPr);
	assert.equal(ok.status, 0, ok.out);
	assert.match(run("画面の修正", fixPr.replace("#1671", "#1672")).out, /根拠のチケット #1672 を取得できない/);
	assert.match(run("画面の修正", `${fixPr}\nエクサンプルを参照した`).out, /機密の語/);
	assert.match(
		run("運用", "- 子チケット: #10\n- 変更の種類: 運用\n\n## 利用者に見える変化\n\n無し。内部の整理だけを行った\n").out,
		/見た目に関わる行/,
	);
	const url = "https://github.com/Ayato-kosaka/nanitabeyo/issues/10#issuecomment-";
	const changed = fixPr
		.replace("画面の修正", "画面の変更")
		.replace("- 根拠のチケット: #1671", `- 合否の依頼: ${url}1\n- オーナーの受け入れ: ${url}2`);
	const accepted = run("画面の変更", changed, comments(null, "2026-12-25T02:00:00Z"));
	assert.equal(accepted.status, 0, accepted.out);
	assert.match(
		run("画面の変更", changed, comments({ slug: "claude" }, "2026-12-25T02:00:00Z")).out,
		/本人の投稿ではない/,
	);
	assert.match(run("画面の変更", changed, comments(null, "2026-12-25T00:00:00Z")).out, /依頼の後/);
});
test("PR: CI への課金される外部 API の追加を検出する", () => {
	const patch = "+          KEY: ${{ secrets.PLACES_TEXT_SEARCH_API_KEY }}";
	assert.equal(findPaidApi([{ status: "M", path: ".github/workflows/pr-check.yml", patch }]).length, 1);
	assert.equal(
		findPaidApi([
			{ status: "M", path: ".github/workflows/db-script-run.yml", patch },
			{ status: "M", path: ".github/workflows/pr-check.yml", patch: patch.replace("+", "-") },
		]).length,
		0,
	);
});

const ticket = `- 種別: 画面の変更\n- 目標: G-2027Q1-1 / 指標: M2\n- 対応する指示: D-20261225-03\n- 基準のコミット: cf7cfee8\n\n## 目的\n\n予約の操作を 1 つにする\n\n## 受け入れ条件\n\n- [ ] 動作: 予約画面へ進める\n- [ ] 見た目: 投稿が最初の画面に入る\n- [ ] 表示先: 店舗詳細\n\n## 維持する事項\n\n- サムネイル\n- 投稿の一覧\n- 営業時間\n\n## 対象外\n\nなし\n`;
test("チケット: 着手の条件の不足を検出する", () => {
	assert.deepEqual(checkTicket({ body: ticket, parent: true }), []);
	has(checkTicket({ body: ticket, parent: null }), "親チケット");
	has(checkTicket({ body: ticket.replace("- 種別: 画面の変更\n", ""), parent: true }), "種別");
	has(checkTicket({ body: ticket.replace("- 目標: G-2027Q1-1 / 指標: M2\n", ""), parent: true }), "目標");
	assert.deepEqual(checkTicket({ body: ticket.replace("G-2027Q1-1 / 指標: M2", "維持"), parent: true }), []);
	has(checkTicket({ body: ticket.replace("- [ ] 見た目: 投稿が最初の画面に入る\n", ""), parent: true }), "見た目");
	has(checkTicket({ body: ticket.replace("- 営業時間\n", ""), parent: true }), "維持する事項");
	has(checkTicket({ body: ticket.replace("cf7cfee8", "main"), parent: true }), "基準のコミット");
	has(
		checkTicket({
			body: `${ticket.replace("画面の変更", "機能・データ")}\n## 登録から表示までの対応表\n\n| 項目 | 登録する画面 | 保存先 | 表示する全画面 | 値が無い場合の表示 |\n| --- | --- | --- | --- | --- |\n| 写真 | 編集 | dish_media |  | 表示しない |\n`,
			parent: true,
		}),
		"空欄",
	);
});
test("チケット: クローズの条件", () => {
	const url = "https://github.com/Ayato-kosaka/nanitabeyo/issues/10#issuecomment-2";
	const done =
		ticket.replace(/- \[ \] (.+)/g, `- [~] $1（${img("b")}）`) +
		`\n- デザインの判定: 10-1 合格\n- オーナーの受け入れ: ${url}\n`;
	const run = (over = {}) =>
		checkClose({
			body: done,
			parent: true,
			owner: "Ayato-kosaka",
			comments: { [url]: { author: "Ayato-kosaka", app: null, body: "合格" } },
			...over,
		});
	assert.deepEqual(run(), []);
	has(run({ openPulls: ["#11"] }), "未マージ");
	has(run({ body: done.replace("[~]", "[ ]") }), "未完了");
	has(run({ body: done.replace(`（${img("b")}）`, "") }), "証拠の URL");
	has(run({ comments: { [url]: { author: "Ayato-kosaka", app: "claude", body: "合格" } } }), "オーナーの受け入れ");
});
test("チケット: クローズの条件と、EAS Build の承認の記録を、コマンドで照合する", () => {
	const url = "https://github.com/Ayato-kosaka/nanitabeyo/issues/10#issuecomment-2";
	const done =
		ticket.replace(/- \[ \] (.+)/g, `- [x] $1（${img("b")}）`) +
		`\n- デザインの判定: 10-1 合格\n- オーナーの受け入れ: ${url}\n`;
	const comment = [
		"GET",
		"issues/comments/2$",
		{
			user: { login: "Ayato-kosaka" },
			performed_via_github_app: null,
			created_at: "2026-12-25T02:00:00Z",
			body: "合格。ビルドも承認します",
		},
	];
	const routes = (pulls) => [
		["GET", "issues/10$", { number: 10, id: 1, state: "open", title: "t", body: done }],
		["GET", "issues/10/parent$", { number: 1 }],
		["GET", "pulls\\?", [pulls]],
		comment,
	];
	const ok = cli("ticket.mjs", ["close", "10"], fakeGh(routes([])).env);
	assert.equal(ok.status, 0, ok.out);
	assert.match(
		cli("ticket.mjs", ["close", "10"], fakeGh(routes([{ number: 11, body: "- 子チケット: #10" }])).env).out,
		/未マージの PR がある: #11/,
	);
	const approval = (title) =>
		cli("assert-approval.mjs", [url], {
			...fakeGh([
				comment,
				[
					"GET",
					"actions/workflows/",
					{ workflow_runs: [{ id: 9, display_title: title, html_url: "https://example.com" }] },
				],
			]).env,
			GITHUB_RUN_ID: "8",
		});
	assert.equal(approval("EAS Build Develop all").status, 0);
	assert.match(approval(`EAS Build Develop all ${url}`).out, /使用済み/);
});
test("チケット: 指示の台帳と、子の本文を照合する", () => {
	const ledger = (rows) =>
		`## 指示の台帳\n\n| 番号 | 要旨 | 種別 | 担当の子 | 受け入れ条件 | 解釈で狭めた範囲 | 提出の予定 | 状態 |\n| --- | --- | --- | --- | --- | --- | --- | --- |\n${rows.join("\n")}\n`;
	const good = "| D-20261225-03 | 操作をまとめる | 新しい要件 | #10 | 動作 | なし | 12/26 | [ ] |";
	const child10 = (n) => (n === "10" ? ticket : null);
	assert.deepEqual(checkLedger(ledger([good]), child10), []);
	has(checkLedger("", child10), "指示の台帳");
	has(checkLedger(ledger([good.replace("#10", "")]), child10), "担当の子チケットが無い");
	has(checkLedger(ledger([good.replace("03", "04")]), child10), "番号の記載が無い");
	has(checkLedger(ledger([good.replace("#10", "#99")]), child10), "取得できない");
	has(checkLedger(ledger([good, good]), child10), "重複");
	has(checkLedger(ledger([good.replace("[ ]", "対応中")]), child10), "状態");
});

const manifest = (over = {}) => ({
	kind: "受け入れ資料",
	surface: "site",
	commit: "abc1234",
	report: "r.html",
	screens: [{ id: "lp/home", name: "紹介" }],
	feedback: [{ id: "D-1" }],
	scenes: [{ flow: "紹介", video: "1.mp4", commit: "abc1234def", caption: "紹介の表示", source_seconds: 60 }],
	...over,
});
const html = (extra = "") =>
	`<h1>受け入れ資料</h1><p>目的: 合否を判断していただく</p><p>対象範囲: 1 画面</p><p>所要時間: 1 分</p><h2>紹介</h2><p>D-1 を反映した</p>${extra}`;
const report = (m, h = html()) => checkReport(m, h, { known: ["lp/home"], duration: () => 40 });
test("提出資料: 掲載漏れ・範囲外の内容・変更点の一覧・版・速度を検出する", () => {
	assert.deepEqual(report(manifest()), []);
	has(report(manifest(), html("<h2>ご判断が必要な事項</h2>")), "対象ではない");
	has(report(manifest(), html("<h2>前の版からの変更点</h2>")), "変更点");
	has(report(manifest(), html('<a href="#">分析</a>')), "リンク先");
	has(report(manifest(), html("<p>分析は作成中</p>")), "完成予定");
	has(report(manifest({ screens: [] })), "lp/home");
	has(report(manifest({ feedback: [{ id: "D-2" }] })), "D-2");
	has(report(manifest({ commit: "fff9999" })), "版");
	has(report(manifest({ scenes: [{ ...manifest().scenes[0], source_seconds: 40 }] })), "1.5 倍");
	has(report(manifest({ scenes: [{ ...manifest().scenes[0], flow: "料金" }, manifest().scenes[0]] })), "順序");
	has(checkReport(manifest(), html(), { known: ["lp/home"], duration: () => 75 }), "60 秒");
});
test("提出資料: 決裁資料は決定事項だけ、比較のページは参考にした画面のリンクを必須とする", () => {
	const board = (text) =>
		checkReport({ kind: "決裁資料", report: "b.html" }, `<h1>決裁資料</h1><p>目的: 料金体系の決裁</p>${text}`);
	assert.deepEqual(board("<p>基本料金は無料とする</p>"), []);
	has(board("<p>料金は検討中である</p>"), "決定していない");
	has(board("<h2>改訂の履歴</h2>"), "変更点");
	const link = "https://example.com/screen";
	const page = `<h1>比較</h1><p>目的: 比較 対象範囲: 1 画面 所要時間: 1 分</p><p>紹介</p><p>本番</p><p>基準画面</p><p>変更後</p>`;
	const compare = (m, h) =>
		checkReport({ kind: "比較のページ", report: "c.html", screens: [{ name: "紹介" }], feedback: [], ...m }, h);
	assert.deepEqual(compare({ reference_links: [link] }, `${page}<a href="${link}">参考にした画面</a>`), []);
	has(compare({}, page), "リンクが無い");
	has(compare({ reference_links: [link] }, page), "掲載されていない");
});
test("提出資料: 画面の一覧を、コードから取得する", () => {
	assert.ok(screensOf("business", read).length >= 30);
	assert.ok(screensOf("site", read).length >= 1);
	assert.ok(screensOf("consumer", read).length >= 10);
});

test("文体: 使用しない語を検出し、正しい語を検出しない", () => {
	for (const text of [
		"確認用の印を付ける",
		"初期の持ち出しは少ない",
		"予定をつまんで移動する",
		"「クーポンあり」を表示する",
		"通知の口を増やす",
	])
		assert.equal(findStyle(text).length, 1, text);
	for (const text of [
		"矢印を押す。印刷する。印象が良い",
		"印刷物に印字する",
		"口コミを表示する",
		"`目印` は使用しない",
		"クーポンありの店舗という表示ではなく内容を書く".replace("クーポンありの", "クーポンの"),
	])
		assert.equal(findStyle(text).length, 0, text);
});
test("連絡: 様式の不足を検出する", () => {
	const ok =
		"【判断】予約の操作の配置\n背景: 主要な操作が 2 つある\n選択肢: A 移動する／B 維持する\n推奨: A。操作が 1 つになる\n回答が無い場合: この画面の展開を停止する\n確認する対象: https://github.com/Ayato-kosaka/nanitabeyo/issues/10";
	assert.deepEqual(checkNotice(ok).problems, []);
	for (const name of ["背景", "選択肢", "推奨", "回答が無い場合"])
		has(
			checkNotice(
				ok
					.split("\n")
					.filter((l) => !l.startsWith(name))
					.join("\n"),
			).problems,
			name,
		);
	has(checkNotice(`【FYI】${"a\n".repeat(3)}`).problems, "2 行以内");
	has(checkNotice("【完了】予約\n現在地: 1/4").problems, "過去の指摘");
});
test("機密: 差分の追加行だけを検査し、ファイルと行番号を返す", () => {
	const diff =
		"diff --git a/a.md b/a.md\n--- a/a.md\n+++ b/a.md\n@@ -3 +3,2 @@\n-エクサンプル\n+料理の写真\n+エクサ ンプルを参照した\n";
	assert.deepEqual(findPrivateInDiff(diff, ["エクサンプル"]), [{ file: "a.md", line: 4, kind: "機密の語" }]);
});
test("機密: 差分の検査をコマンドとして実行し、検出した語を表示しない", () => {
	const dir = mkdtempSync(path.join(tmp, "repo-"));
	const git = (...a) =>
		spawnSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.com", ...a], { encoding: "utf8" });
	git("init", "-q", "-b", "main");
	git("commit", "-q", "--allow-empty", "-m", "a");
	git("checkout", "-q", "-b", "work");
	writeFileSync(path.join(dir, "a.md"), "料理の写真\n");
	git("add", ".");
	git("commit", "-q", "-m", "エクサンプルを参考にした");
	const r = cli("check-public-text.mjs", ["--diff", "main"], { CONFIDENTIAL_TERMS: "エクサンプル" }, dir);
	assert.equal(r.status, 1, r.out);
	assert.match(r.out, /コミットの文面/);
	assert.ok(!r.out.includes("エクサンプル"));
	assert.equal(cli("check-public-text.mjs", ["--diff", "main"], { CONFIDENTIAL_TERMS: "別の語" }, dir).status, 0);
});

test("受け入れの記録: 否定・差し戻し・条件付きの返答を、合格と判定しない", () => {
	for (const text of ["合格です", "ＯＫ", "これで承認します", "問題ありません", "マージしてください", "OK, going live"])
		assert.ok(saysYes(text), text);
	for (const text of [
		"不合格",
		"合格ではありません",
		"OKではない",
		"承認できません",
		"承認しません",
		"承認はまだです",
		"合格。ただし文言は修正してください",
		"NG",
		"まだです",
		"確認しました",
		"",
		undefined,
	])
		assert.ok(!saysYes(text), text);
});
test("EAS Build の承認: オーナー本人のコメントを、1 回だけ使用できる", () => {
	const url = "https://github.com/Ayato-kosaka/nanitabeyo/issues/10#issuecomment-5";
	const comment = { author: "Ayato-kosaka", app: null, body: "develop のビルドを承認します" };
	const run = (over = {}) =>
		checkApproval({
			url,
			comment,
			owner: "Ayato-kosaka",
			current: 2,
			runs: [{ id: 2, display_title: `EAS Build Develop all ${url}` }],
			...over,
		});
	assert.deepEqual(run(), []);
	has(run({ url: "承認済み" }), "URL");
	has(run({ comment: undefined }), "取得できない");
	has(run({ comment: { ...comment, app: "claude" } }), "本人");
	has(run({ comment: { ...comment, body: "まだ承認しない。ビルドは不要" } }), "承認の記載");
	has(run({ comment: { ...comment, body: "合格" } }), "ビルドを承認する旨");
	has(
		run({ runs: [{ id: 1, display_title: `EAS Build Preview ios ${url}`, html_url: "https://example.com" }] }),
		"使用済み",
	);
	for (const f of ["develop", "preview-prod", "submit-prod"]) {
		const yml = read(`.github/workflows/eas-build-${f}.yml`);
		assert.match(yml, /approval_url:\n[\s\S]{0,120}required: true/);
		const order = [
			yml.indexOf("run: node scripts/team/assert-approval.mjs"),
			yml.search(/^ +(?:run: )?(?:p?npx )eas-cli build/m),
		];
		assert.ok(order[0] > 0 && order[0] < order[1], `${f}: ${order}`);
	}
});

/** 照合語の検出例。決着済みの事項ごとに 1 件 */
const EXAMPLES = {
	店舗登録の確認項目: "地図の施設から店舗を登録する際の確認のダイアログを省略してもよいか",
	店舗情報の補完: "オープンデータに無い店舗の住所を補完する方法を提案する",
	店舗の画像: "店舗の画像が無い場合は、代わりの画像を表示する",
	google_place_id: "google_place_id を NULL 許可に変更する",
	外部依存の撤去の順序: "代替の実装の前に、既存の取得を停止してもよいか",
	レビューの保存: "Google のレビューの保存を停止する",
	一括取り込みの写真: "一括取り込みの写真の保存を停止する",
	"依存を 0 にする期限": "Google への依存を 0 にする期限を決めていただきたい",
	"CI での課金 API": "CI で Places API を実行する試験を追加する",
	月額上限の設定: "月額上限の設定を完了条件に含める",
	取得枠の引き上げ: "Places の 429 が続くため、日次の枠の引き上げを提案する",
	定期の通知: "毎日の通知を開始する",
	通知の経路: "通知を Slack にまとめてよいか",
	"09-21 の障害の調査": "9月21日の障害の契機の調査を続ける",
	委譲済みの操作の承認: "main へのマージを承認していただきたい",
	"開発用 DB の配置": "開発用の DB を有料の組織に配置してよいか",
	クーポンの影響範囲: "クーポンのある店舗を検索で優先する",
	一般向けの改修の範囲: "一般向けアプリを全面的に刷新する",
	主ボタンの色: "店舗向けの主ボタンの色を青に変更する",
	特典の表示: "「クーポンあり」を表示する",
	"店舗の外観・内観の写真": "外観の写真を必須とする",
	メニューの写真: "メニューの写真を別の表に保存する",
	受け入れ資料: "受け入れ資料に判断事項を含める",
	"料金体系・特典の条件": "導入費用を全店舗で無料とする",
	決裁資料の内容: "決裁資料に、前の版からの変更点を載せる",
};
test("決着済みの事項: 全行に照合語があり、検出例に一致し、誤検出の例に一致しない", () => {
	const md = read(".claude/rules/decided.md");
	assert.deepEqual(checkDecidedMap(md), []);
	assert.equal(decidedRows(md).length, DECIDED.length);
	assert.deepEqual(
		DECIDED.filter((d) => !matchDecided(EXAMPLES[d.id] ?? "").includes(d)).map((d) => d.id),
		[],
	);
	for (const text of [
		"店舗詳細の見本の合否を判断していただきたい",
		"証明書の期限が 1 月 10 日に終了する。更新する",
		"予約の画面の見出しの文言を修正する",
		"EAS Build の実行を承認していただきたい",
		"分析の画面に前の期間との比較を加える",
	])
		assert.deepEqual(
			matchDecided(text).map((d) => d.id),
			[],
			text,
		);
	has(checkDecidedMap(`${md}\n| 2026-12-26 | 新しい事項 | しない | 全体 | — | \`x\` |`), "0 件");
});

test("指示書: 現在の指示書が合格する", () => {
	const r = cli("assert-instructions.mjs");
	assert.equal(r.status, 0, r.out);
});
test("指示書: 行数・参照先・廃止した名称・用語・判定役の道具・種別の欠落を検出する", () => {
	const dir = mkdtempSync(path.join(tmp, "docs-"));
	for (const d of [".claude/rules", ".claude/agents", ".claude/skills/a"])
		mkdirSync(path.join(dir, d), { recursive: true });
	const put = (f, text) => writeFileSync(path.join(dir, f), text);
	put(
		"CLAUDE.md",
		`${"a\n".repeat(190)}[b](docs/none.md) を確認し、ui-review を使う。目印を付ける。\`node scripts/team/none.mjs\`\n\`\`\`bash\nnode scripts/team/none.mjs x\n\`\`\`\n`,
	);
	put(".claude/rules/decided.md", read(".claude/rules/decided.md"));
	put(".claude/rules/x.md", "# x\n");
	put(".claude/agents/design-judge.md", "---\nname: design-judge\ndescription: d\ntools: Read, Write\n---\n");
	put(".claude/skills/a/SKILL.md", "---\nname: b\ndescription: d\n---\n");
	const { problems } = checkInstructions(dir, []);
	for (const word of [
		"上限は 150 行",
		"上限は 200 行",
		"docs/none.md",
		"scripts/team/none.mjs",
		"廃止した名称",
		"フラグ",
		"書き込みの道具",
		"paths が無い",
		"フォルダ名と一致しない",
		"判定役の定義が無い",
		...KINDS,
	])
		has(problems, word);
});

test("画面の計測: 主要な操作・料理の面積・はみ出しを判定する", () => {
	const m = { primary: ["予約する"], small: [], dishShare: 0.4, overflow: 0, broken: [] };
	assert.deepEqual(checkMetrics(m, RULES.consumer, { minDishShare: 0.4 }), []);
	has(checkMetrics({ ...m, primary: ["予約する", "電話する"] }, RULES.business), "2 件");
	const color = { first: 0.468, full: 0.2 };
	assert.deepEqual(checkMetrics({ ...m, color, primary: ["無料で始める", "無料で始める"] }, RULES.site), []);
	has(checkMetrics({ ...m, color: { first: 0.149, full: 0.5 } }, RULES.site), "色の付いた面");
	has(checkMetrics(m, RULES.site), "未計測");
	has(checkMetrics({ ...m, dishShare: 0 }, RULES.consumer), "料理の写真");
	has(checkMetrics(m, RULES.consumer, { minDishShare: 0.5 }), "下回る");
	has(checkMetrics({ ...m, overflow: 12 }, RULES.site), "はみ出し");
});
test("比較画像: 非公開フォルダの未設定、リポジトリの中の指定、リンクの無い基準画面を停止する", () => {
	const args = ["--name", "a", "--after", "/p/a.png", "--reference", "/p/r.png"];
	assert.equal(cli("compare-screens.mjs", [...args, "--link", "https://example.com"]).status, 2);
	assert.equal(
		cli("compare-screens.mjs", [...args, "--link", "https://example.com"], { NB_PRIVATE_DIR: root }).status,
		2,
	);
	assert.match(cli("compare-screens.mjs", args, { NB_PRIVATE_DIR: tmp }).out, /参考にした画面へのリンク/);
});

const hook = (tool_name, tool_input, env = {}) => {
	const r = spawnSync(process.execPath, [path.join(root, ".claude/hooks/gate.mjs")], {
		encoding: "utf8",
		input: JSON.stringify({ tool_name, tool_input, cwd: root }),
		env: { PATH: process.env.PATH, CLAUDE_PROJECT_DIR: root, ...env },
	});
	assert.equal(r.status, 0, r.stderr);
	return r.stdout ? JSON.parse(r.stdout).hookSpecificOutput.permissionDecisionReason : "";
};
test(
	"フック: 検査を通していない委譲・公開・提出を拒否する",
	{ skip: !existsSync(path.join(root, ".claude/hooks/gate.mjs")) },
	() => {
		assert.match(hook("Agent", { subagent_type: "ui-designer", prompt: "店舗詳細を作成する" }), /委譲票が無い/);
		assert.match(hook("Agent", { prompt: "app-business の分析の画面を改修する" }), /委譲票が無い/);
		assert.match(
			hook("Agent", { subagent_type: "implementer", prompt: JSON.stringify(bug({ reproduction: undefined })) }),
			/reproduction/,
		);
		assert.equal(
			hook("Agent", { subagent_type: "implementer", prompt: `委譲票\n${JSON.stringify(bug(), null, 2)}` }),
			"",
		);
		assert.equal(hook("Agent", { subagent_type: "Explore", prompt: "app-expo の画面を調査する" }), "");
		assert.match(hook("Workflow", { script: "agent('app-expo の画面を改修する')" }), /screen-change/);
		assert.match(hook("Bash", { command: "pkill -f vite" }), /PID/);
		assert.match(hook("Bash", { command: "gh workflow run notify-owner.yml -f issue=1" }), /notify\.mjs/);
		assert.match(hook("Bash", { command: 'gh api repos/o/r/issues/1/comments -f body="a"' }), /ファイルに保存/);
		const file = save("post.md", "エクサンプルを参照した");
		assert.match(
			hook(
				"Bash",
				{ command: `gh api repos/o/r/issues/1/comments -F body=@${file}` },
				{ CONFIDENTIAL_TERMS: "エクサンプル" },
			),
			/不合格/,
		);
		assert.equal(
			hook(
				"Bash",
				{ command: `gh api repos/o/r/issues/1/comments -F body=@${file}` },
				{ CONFIDENTIAL_TERMS: "別の語" },
			),
			"",
		);
		assert.equal(hook("Bash", { command: "git status" }), "");
		assert.match(hook("SendUserFile", { files: ["/tmp/none.html"] }), /判定の記録が無い/);
	},
);
