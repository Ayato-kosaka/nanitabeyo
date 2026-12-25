// 指示書・公開文・画面の検査の試験。実行: node --test scripts/team/__tests__/*.test.mjs
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { checkInstructions } from "../lib/instructions.mjs";
import { RULES, checkMetrics } from "../lib/screen.mjs";
import { checkNotice, findPrivateInDiff, findStyle } from "../lib/text.mjs";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const tmp = mkdtempSync(path.join(os.tmpdir(), "team-test-"));
after(() => rmSync(tmp, { recursive: true, force: true }));
const save = (name, text) => {
	const file = path.join(tmp, name);
	writeFileSync(file, text);
	return file;
};
const terms = (text) => ({ PRIVATE_TERMS_FILE: save("terms.txt", text) });
const cli = (script, args = [], env = {}, cwd = root) => {
	const r = spawnSync(process.execPath, [path.join(root, "scripts/team", script), ...args], {
		encoding: "utf8",
		cwd,
		env: { PATH: process.env.PATH, HOME: process.env.HOME, ...env },
	});
	return { status: r.status, out: `${r.stdout}${r.stderr}` };
};
const has = (problems, word) =>
	assert.ok(
		problems.some((p) => p.includes(word)),
		`「${word}」を検出していない: ${problems.join(" / ")}`,
	);

test("文体: 使用しない語を検出し、正しい語を検出しない", () => {
	for (const text of [
		"確認用の印を付ける",
		"初期の持ち出しは少ない",
		"予定をつまんで移動する",
		"「クーポンあり」を表示する",
		"通知の口を増やす",
		"お店の画面を開く",
		"この店の写真を表示する",
		"店向けの機能を追加する",
		"慎重・ふつう・強気の 3 案で試算する",
		"慎重シナリオの売上を示す",
		"目標に届かない",
		"今月の結果は目標に届いていない",
		"更新が端末に届いた",
		"画面を直す",
		"一覧を作り直した",
		"外側の器の高さが 0 になる",
		"権限の確認に穴がある",
	])
		assert.equal(findStyle(text).length, 1, text);
	for (const text of [
		"矢印を押す。印刷する。印象が良い",
		"印刷物に印字する",
		"口コミを表示する",
		"`目印` は使用しない",
		"クーポンの店舗という表示ではなく内容を書く",
		"店舗名と店長の名前を、来店の前に専門店とチェーン店で確認した。対象は 5 店である",
		"ボタンの文言は「お店へ電話する」とする",
		"慎重に確認し、基本シナリオを採用する",
		"確認のメールが届いた。オーナーの回答は、届いた時点で反映する",
		"構成を見直し、取得し直した値で、直前の版と直接比較する",
		"容器と食器、機器を器具の横に置き、料理を器に盛る",
		"穴子の写真と穴場の店舗を表示する",
	])
		assert.equal(findStyle(text).length, 0, text);
});

test("連絡: 種別・必須の項目・行数・番号の説明の不足を検出する", () => {
	const ok =
		"【判断】予約の操作の配置\n背景: 主要な操作が 2 つある\n選択肢: A 移動する／B 維持する\n推奨: A。操作が 1 つになる\n回答が無い場合: A で進める\n確認する対象: https://github.com/Ayato-kosaka/nanitabeyo/issues/10";
	assert.deepEqual(checkNotice(ok), []);
	for (const name of ["背景", "選択肢", "推奨", "回答が無い場合"]) {
		const lines = ok.split("\n").filter((l) => !l.startsWith(name));
		has(checkNotice(lines.join("\n")), name);
	}
	has(checkNotice(`【FYI】${"a\n".repeat(3)}`), "2 行以内");
	has(checkNotice("【完了】予約\n現在地: 1/4"), "過去の指摘");
	has(checkNotice("修正しました。確認をお願いします。"), "先頭");
	has(checkNotice("【判断】#843 を dev に適用してよいか。"), "#843: URL が無い");
	const r = cli("check-public-text.mjs", ["--notice", save("n.md", "【FYI】確認用の目印を付けました。\n")]);
	assert.equal(r.status, 1);
	assert.match(r.out, /目印/);
	assert.match(r.out, /目視で確認する語/);
});

test("文体: 短い文面を、標準入力で検査する", () => {
	const run = (input) =>
		spawnSync(process.execPath, [path.join(root, "scripts/team/check-public-text.mjs"), "--style", "-"], {
			encoding: "utf8",
			input,
			cwd: root,
		}).status;
	assert.equal(run("画面を直しました\n"), 1);
	assert.equal(run("画面を修正しました\n"), 0);
});

test("連絡: オーナー本人の操作の依頼は、手順と完了の確認方法があれば合格する", () => {
	const text =
		"【判断】証明書の更新に伴うログイン\n背景: 期限が 1 月 10 日である\n手順: 下の画面を開き、ログインする\n完了の確認方法: 画面に「更新済み」と表示される\n回答が無い場合: 期限の後、ログインの機能が停止する\n画面: https://example.com/a";
	assert.deepEqual(checkNotice(text), []);
});

test("機密: 差分の追加行だけを検査し、ファイルと行番号を返す", () => {
	const diff =
		"diff --git a/a.md b/a.md\n--- a/a.md\n+++ b/a.md\n@@ -3 +3,2 @@\n-エクサンプル\n+料理の写真\n+エクサ ンプルを参照した\n";
	assert.deepEqual(findPrivateInDiff(diff, ["エクサンプル"]), [{ file: "a.md", line: 4, kind: "機密の語" }]);
});

test("機密: 差分とコミットの文面を検査し、検出した語を表示しない", () => {
	const dir = mkdtempSync(path.join(tmp, "repo-"));
	const git = (...a) =>
		spawnSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.com", ...a], { encoding: "utf8" });
	git("init", "-q", "-b", "main");
	git("commit", "-q", "--allow-empty", "-m", "a");
	git("checkout", "-q", "-b", "work");
	writeFileSync(path.join(dir, "a.md"), "料理の写真\n");
	git("add", ".");
	git("commit", "-q", "-m", "エクサンプルを参考にした");
	const r = cli("check-public-text.mjs", ["--diff", "main"], terms("エクサンプル"), dir);
	assert.equal(r.status, 1, r.out);
	assert.match(r.out, /コミットの文面/);
	assert.ok(!r.out.includes("エクサンプル"));
	assert.equal(cli("check-public-text.mjs", ["--diff", "main"], terms("別の語"), dir).status, 0);
});

test("機密: 語の一覧が無い場合は、警告を表示し、残りの項目を検査する", () => {
	const r = cli("check-public-text.mjs", [save("p.md", "店舗詳細の投稿の一覧を修正した")]);
	assert.equal(r.status, 0, r.out);
	assert.match(r.out, /警告: 機密の語の一覧/);
	assert.match(r.out, /未照合/);
	assert.equal(cli("check-public-text.mjs", [save("k.md", `鍵: ghp_${"a".repeat(36)}`)]).status, 1);
});

test("指示書: 現在の指示書が合格する", () => {
	const r = cli("assert-instructions.mjs");
	assert.equal(r.status, 0, r.out);
});

test("指示書: 行数・参照先・廃止した名称・用語・判定役の道具の問題を検出する", () => {
	const dir = mkdtempSync(path.join(tmp, "docs-"));
	for (const d of [".claude/rules", ".claude/agents", ".claude/skills/a"])
		mkdirSync(path.join(dir, d), { recursive: true });
	const put = (f, text) => writeFileSync(path.join(dir, f), text);
	put(
		"CLAUDE.md",
		`${"a\n".repeat(190)}[b](docs/none.md) を確認し、ui-review を使う。目印を付ける。\`node scripts/team/none.mjs\`\n\`\`\`bash\nnode scripts/team/none.mjs x\n\`\`\`\n`,
	);
	put(".claude/rules/decided.md", readFileSync(path.join(root, ".claude/rules/decided.md"), "utf8"));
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
	const linked = [...args, "--link", "https://example.com"];
	assert.equal(cli("compare-screens.mjs", linked).status, 2);
	assert.equal(cli("compare-screens.mjs", linked, { NB_PRIVATE_DIR: root }).status, 2);
	assert.match(cli("compare-screens.mjs", args, { NB_PRIVATE_DIR: tmp }).out, /参考にした画面へのリンク/);
});
