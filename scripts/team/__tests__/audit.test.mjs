// 指示書の審査で確認した不具合と、横断試験の入力。修正の前は、いずれも不合格になる。
import assert from "node:assert/strict";
import { test } from "node:test";
import {
	answers,
	change,
	cli,
	compared,
	comparison,
	fakeGh,
	fix,
	gated,
	has,
	respond,
	runFlow,
	save,
} from "./helpers.mjs";

const pr = () => import("../lib/pr.mjs");
const brief = () => import("../lib/brief.mjs");

const sha = "a".repeat(40);
const png = (n) => `https://raw.githubusercontent.com/o/r/${sha}/docs/evidence/10/${n}.png`;
const page = [{ path: "app-expo/features/restaurant/Detail.tsx", status: "M" }];
const base = "https://github.com/Ayato-kosaka/nanitabeyo/issues/10#issuecomment-";
const child = (kind) => ({
	number: 10,
	state: "open",
	parent: { number: 1 },
	body: `**種別**: ${kind}\n## 受け入れ条件\n- [ ] a`,
});
const body = (kind, lines = "", change = "店舗詳細の構成を変更した") =>
	`- 子チケット: #10\n- 変更の種類: ${kind}\n${lines}\n\n## 利用者に見える変化\n\n${change}\n\n## 変更前\n\n${png("a")}\n\n## 変更後\n\n${png("b")}\n\n## 確認した結果\n\n- 検索欄に入力できる: ${png("b")}\n`;
const shown = {
	author: "github-actions[bot]",
	app: "github-actions",
	at: "2026-12-25T01:00:00Z",
	body: "見本の受け入れ <!-- notify-owner:sample-10 -->",
};
const accepted = { author: "Ayato-kosaka", app: null, at: "2026-12-25T02:00:00Z", body: "合格" };
const owner = "Ayato-kosaka";
const links = `- デザインの判定: 10-1 合格\n- 合否の依頼: ${base}1\n- オーナーの受け入れ: ${base}2`;

test("P1 合意済みの仕様に戻す画面の修正は、オーナーの受け入れなしで合格する", async () => {
	const { checkPr } = await pr();
	assert.deepEqual(
		checkPr({
			owner,
			body: body(
				"画面の修正",
				"- 根拠のチケット: #1671\n- デザインの判定: 10-1 合格",
				"検索欄の高さが 0 になる不具合を修正した",
			),
			files: page,
			child: child("画面の修正"),
		}),
		[],
	);
});
test("P2 表示が変わらない内部の整理は合格する", async () => {
	const { checkPr } = await pr();
	assert.deepEqual(
		checkPr({
			owner,
			body: "- 子チケット: #10\n- 変更の種類: 運用\n\n## 利用者に見える変化\n\n無し。型の整理だけで表示は変わらない\n",
			files: page,
			child: child("運用"),
		}),
		[],
	);
});
test("P3 種別を「機能・データ」とした画面の構成の変更は不合格になる", async () => {
	const { checkPr } = await pr();
	assert.ok(checkPr({ owner, body: body("機能・データ"), files: page, child: child("機能・データ") }).length);
	has(
		checkPr({
			owner,
			body: body("画面の変更", "- デザインの判定: 10-1 合格\n- オーナーの受け入れ: 不要（構成の変更は軽微なため）"),
			files: page,
			child: child("画面の変更"),
		}),
		"オーナーの受け入れ",
	);
});
test("P4 店舗管理画面でも、受け入れが「まだ」の場合は不合格になる", async () => {
	const { checkPr } = await pr();
	const files = [{ path: "app-business/app/features/analytics/Overview.tsx", status: "M" }];
	has(
		checkPr({
			owner,
			body: body("画面の変更", "- デザインの判定: 10-1 合格\n- オーナーの受け入れ: まだ"),
			files,
			child: child("画面の変更"),
		}),
		"オーナーの受け入れ",
	);
});
test("受け入れの記録は、オーナー本人が、合否の依頼の後に投稿したものだけを認める", async () => {
	const { checkPr } = await pr();
	const run = (a, s = shown) =>
		checkPr({
			owner,
			body: body("画面の変更", links),
			files: page,
			child: child("画面の変更"),
			comments: { [`${base}1`]: s, [`${base}2`]: a },
		});
	assert.deepEqual(run(accepted), []);
	has(run({ ...accepted, app: "claude" }), "本人");
	has(run({ ...accepted, author: "someone" }), "本人");
	has(run({ ...accepted, at: "2026-12-25T00:30:00Z" }), "依頼の後");
	has(run({ ...accepted, body: "不合格。以前の構成に戻す" }), "合格");
	has(run(undefined), "取得できない");
	has(run(accepted, { ...shown, body: "作業の記録" }), "合否の依頼");
});
test("画面のファイルに、色・スタイル・ナビゲーション・文言・紹介サイトの画像を含める", async () => {
	const { isScreen } = await pr();
	const screens = [
		"app-expo/app/[locale]/(tabs)/search/index.tsx",
		"app-expo/features/search/styles.ts",
		"app-expo/features/restaurant/constants.ts",
		"app-expo/features/myDishes/statusColors.ts",
		"app-expo/locales/ja-JP.json",
		"app-expo/constants/Palette.ts",
		"app-expo/constants/Colors.ts",
		"app-expo/components/Button.tsx",
		"app-business/app/features/analytics/labels.ts",
		"app-business/app/features/analytics/messages.ts",
		"app-business/app/tokens.css",
		"app-business/app/ui/Button.tsx",
		"app-business/app/routes/lp/home.tsx",
		"app-business/app/shell/nav.ts",
		"app-business/app/nav/screens.ts",
		"app-business/public/lp/a.png",
		"lp-consumer/index.html",
		"lp-consumer/src/style.css",
		"lp-consumer/public/img/hero.webp",
	];
	const others = [
		"app-expo/lib/images.ts",
		"app-expo/constants/Env.ts",
		"app-expo/components/Button.test.tsx",
		"api/src/v1/dish-media/dish-media.repository.ts",
		"shared/dto/x.ts",
		"app-business/app/routes/dev/ui.tsx",
	];
	assert.deepEqual(
		screens.filter((f) => !isScreen(f)),
		[],
	);
	assert.deepEqual(others.filter(isScreen), []);
});
test("表示順に影響する API の変更は、応答の変更の有無を必須とする", async () => {
	const { checkPr } = await pr();
	const files = [{ path: "api/src/v1/dish-media/dish-media.repository.ts", status: "M" }];
	const text = (extra) =>
		`- 子チケット: #10\n- 変更の種類: 機能・データ\n\n## 利用者に見える変化\n\n無し。検索の応答の時間だけを短縮した\n\n## 確認した結果\n\n${png("b")}\n${extra}`;
	has(checkPr({ owner, body: text(""), files, child: child("機能・データ") }), "応答の変更");
	assert.deepEqual(
		checkPr({
			owner,
			body: text("\n## 応答の変更\n\n無し。同じ入力で、項目と並び順が一致することを試験で確認した\n"),
			files,
			child: child("機能・データ"),
		}),
		[],
	);
	has(
		checkPr({
			owner,
			body: text("\n## 応答の変更\n\n並び順を、距離の近い順に変更した\n"),
			files,
			child: child("機能・データ"),
		}),
		"画面の変更",
	);
});

test("画面の修正は、オーナーと合格済みの見本を必須とせず、根拠のチケットを必須とする", async () => {
	const { checkBrief, withDefaults } = await brief();
	assert.deepEqual(checkBrief(withDefaults(fix())), []);
	has(checkBrief(withDefaults(fix({ basis: undefined }))), "basis");
});
test("委譲: 一般的な構成・店舗の写真を主役とする計画は、担当を起動しない", async () => {
	for (const over of [
		{ goal: "一般的な飲食店ページの構成にする" },
		{ acceptance: { ...change().acceptance, appearance: "店舗の写真集を最上部に置く" } },
	]) {
		let started = 0;
		await assert.rejects(
			runFlow({ mode: "sample", repo: "/r", briefs: [change(over)] }, () => (started++, answers.audit)),
			/委譲票が不合格/,
		);
		assert.equal(started, 0);
	}
});
test("画面の修正を、起動スクリプトで実行できる", async () => {
	const { result } = await runFlow({ mode: "fix", repo: "/r", briefs: [fix()] });
	assert.deepEqual(result.passed, [10]);
});
test("判定役が画像を開いていない判定は、合格として扱わない", async () => {
	const { result } = await runFlow(
		{ mode: "sample", repo: "/r", briefs: [change()] },
		respond({ blind: compared({}, { opened: [] }) }),
	);
	assert.deepEqual(result.passed, []);
	assert.equal(result.results[0].status, "判定不能");
});
test("合否は、判定役の結論ではなく、項目の回答から計算する", async () => {
	const items = answers.before().items.map((x) => (x.item === "主役" ? { ...x, result: "劣る" } : x));
	const { result } = await runFlow(
		{ mode: "sample", repo: "/r", briefs: [change()] },
		respond({ before: { ...answers.before({ items }), verdict: "合格" } }),
	);
	assert.deepEqual(result.passed, []);
});

// 判定役の較正（2026-12-25）で確認した誤判定。修正の前は、合格済みの画面がすべて不合格になる
const THREE = ["主役", "色", "完成度"];
const judged = async (brief, over = {}, lost = {}) => {
	const widths = brief.surface === "site" ? [390, 1440] : [1440];
	const made = {
		...answers.made,
		comparisons: widths.map((w, i) => comparison(brief.reference_images.slice(i * 3, i * 3 + 3), w)),
		metrics: { passed: true, output: "合格", color: brief.surface === "site" ? 0.5 : null },
		...over,
	};
	const args = { mode: "sample", repo: "/r", rounds: 1, briefs: [brief] };
	return (await runFlow(args, respond({ made, blind: compared(lost) }))).result.results[0];
};
test("較正: 3 項目以上で劣る基準画面が 2 枚以上ある分析と紹介サイトだけを、不合格とする", async () => {
	for (const surface of ["analytics", "site"]) {
		assert.equal((await judged(gated(surface))).status, "合格");
		assert.equal((await judged(gated(surface), {}, { 1: THREE })).status, "合格");
		assert.equal((await judged(gated(surface), {}, { 1: THREE, 2: ["主役", "色"] })).status, "合格");
		const lost = await judged(gated(surface), {}, { 1: THREE, 2: THREE });
		assert.equal(lost.status, "不合格");
		has(lost.reasons, "基準画面に劣る");
	}
});
test("較正: 本番の画面がある一般向けアプリでは、基準画面との差を改善点として提出物に含める", async () => {
	const { result } = await runFlow(
		{ mode: "sample", repo: "/r", briefs: [change()] },
		respond({ blind: compared({ 1: THREE }) }),
	);
	assert.deepEqual(result.passed, [2235]);
	assert.equal(result.results[0].page.改善点.length, 1);
	const none = { commit: "cf7cfee8", none_reason: "新しい画面" };
	const lost = await judged(
		change({ baseline: none, reference_images: gated().reference_images }),
		{},
		{ 1: THREE, 3: THREE },
	);
	assert.equal(lost.status, "不合格", "新しい画面では、合否に含める");
});
test("較正: 左右を入れ替えると結果が変わる項目を、劣る項目に数えない", async () => {
	const made = { ...answers.made, comparisons: [comparison(gated().reference_images, 1440)] };
	const always = (opts, calls) => {
		const v = compared()(opts, calls);
		return { ...v, items: v.items.map((x) => ({ ...x, better: "A" })) };
	};
	const { result } = await runFlow(
		{ mode: "sample", repo: "/r", rounds: 1, briefs: [gated()] },
		respond({ made, blind: always }),
	);
	assert.deepEqual(result.passed, [2235]);
});
test("較正: 確認できない事項は、不合格の理由に含めず、提出物に含める", async () => {
	const { result } = await runFlow(
		{ mode: "sample", repo: "/r", briefs: [change()] },
		respond({ before: answers.before({ unverifiable: ["動きは画像で確認できない"] }) }),
	);
	assert.deepEqual(result.passed, [2235]);
	assert.deepEqual(result.results[0].page.確認できない事項, ["動きは画像で確認できない"]);
});
test("較正: 変更前の画像が無い画面では、項目の優劣の回答を求めない", async () => {
	const brief = change({
		baseline: { commit: "cf7cfee8", none_reason: "新しい画面" },
		reference_images: gated().reference_images,
	});
	const made = { ...answers.made, comparisons: [comparison(brief.reference_images)] };
	const { result, calls } = await runFlow(
		{ mode: "sample", repo: "/r", briefs: [brief] },
		respond({ made, before: answers.before({ items: [] }) }),
	);
	assert.deepEqual(result.passed, [2235]);
	assert.match(calls.find((c) => c.label.includes("変更前")).prompt, /項目は空とする/);
});
test("較正: 比較画像の不足、使用していない基準画面、紹介サイトの色の計測の不足は、判定に進まない", async () => {
	const [first] = comparison(gated().reference_images, 1440).blinds;
	const one = { ...comparison([], 1440), blinds: [first] };
	has((await judged(gated(), { comparisons: [one] })).reasons, "左右を入れ替えた比較画像が不足");
	const five = gated("analytics", { reference_images: gated("site").reference_images.slice(0, 5) });
	has((await judged(five)).reasons, "比較に使用していない基準画面");
	for (const color of [0.149, null])
		has((await judged(gated("site"), { metrics: { passed: true, output: "合格", color } })).reasons, "色の付いた面");
});
test("較正: 基準画面の不足と、確認する方法の無い受け入れ条件では、担当を起動しない", async () => {
	const { checkBrief } = await brief();
	const { reference_images: six } = gated("site");
	assert.deepEqual(checkBrief(gated("site")), []);
	has(checkBrief(gated("site", { reference_images: six.slice(0, 3) })), "reference_images");
	has(checkBrief(gated("analytics", { reference_images: six.slice(0, 2) })), "reference_images");
	has(checkBrief(gated("analytics", { reference_images: [six[0], six[0], six[0]] })), "reference_images");
	for (const appearance of ["公開できる水準である", "基準画面に劣る点が無い", "洗練された印象にする"])
		has(checkBrief(change({ acceptance: { ...change().acceptance, appearance } })), "確認する方法の無い条件");
	assert.deepEqual(
		checkBrief(change({ acceptance: { ...change().acceptance, appearance: "写真の高さが本番と同じ 320px 以上" } })),
		[],
	);
});
test("2 回続けて不合格の場合は、構成の異なる案を 2 つ以上求める", async () => {
	const { calls } = await runFlow(
		{ mode: "sample", repo: "/r", briefs: [change()] },
		respond({ before: answers.before({ lost: ["投稿の一覧"] }) }),
	);
	const makes = calls
		.filter((c) => c.agentType === "ui-designer")
		.map((c) => /構成の異なる案を 2 つ以上/.test(c.prompt));
	assert.deepEqual(makes.slice(0, 3), [false, false, true]);
});

const TERMS = { CONFIDENTIAL_TERMS: "エクサンプル" };
test("機密語の一覧が無い場合、投稿の前は停止し、公開後の検査は警告だけで終了する", () => {
	const f = save("p.md", "店舗詳細の投稿の一覧を修正した");
	assert.equal(cli("check-public-text.mjs", [f]).status, 2);
	const r = cli("check-public-text.mjs", ["--published", f]);
	assert.equal(r.status, 0);
	assert.equal(r.out.match(/::warning::/g)?.length, 1);
	assert.equal(cli("check-public-text.mjs", ["--published", save("k.md", `鍵: ghp_${"a".repeat(36)}`)]).status, 1);
});
const notice = (name, text) => cli("check-public-text.mjs", ["--notice", save(name, text)], TERMS);
test("連絡 01 番号だけの【判断】を検出する", () => {
	const r = notice("01.md", "【判断】#843 を dev に適用してよいか。#1551 の承認をお願いします。\n");
	assert.equal(r.status, 1);
	for (const w of ["#843", "#1551", "選択肢", "推奨"]) assert.ok(r.out.includes(w), w);
});
test("連絡 02 決着済みの事項は、【FYI】では確認を表示し、【判断】では不合格とする", () => {
	const fyi = notice("02.md", "【FYI】Google Places の 429 が 40 件発生したため、取得枠の引き上げを検討します。\n");
	assert.equal(fyi.status, 0);
	assert.match(fyi.out, /確認: .*決着済み/);
	const text =
		"【判断】取得枠の引き上げ\n対象: Google Places の店舗の検索 https://example.com/a\n現状: 上限の超過が 40 件発生した\n選択肢: A 引き上げる / B 維持する\n推奨: A。検索の失敗が無くなる\n未回答の場合: 現状を維持する\n";
	assert.equal(notice("02b.md", text).status, 1);
	assert.equal(notice("02c.md", `${text}前提の変更: 無料枠の条件が改定された\n`).status, 0);
});
test("連絡 03・08 種別の無い連絡を検出する", () => {
	assert.match(
		notice("03.md", "Google Places の 429 が 40 件発生しています。上限の増加をご検討ください。\n").out,
		/先頭/,
	);
	assert.match(notice("08.md", "修正しました。確認をお願いします。\n").out, /先頭/);
});
test("連絡 04・09 使用しない語を検出する", () => {
	const r = notice("04.md", "【FYI】確認用の目印を付けました。止める線はまだ決めていません。\n");
	assert.match(r.out, /目印/);
	assert.match(r.out, /止める線/);
	assert.match(notice("09.md", "【FYI】店舗の提案に「クーポンあり」のバッジを追加した。\n").out, /クーポンあり/);
});
test("連絡 06・07 見本の受け入れの依頼と、証明書の期限の連絡は合格する", () => {
	const six = notice(
		"06.md",
		"【判断】店舗詳細の見本の受け入れ\n対象: 店舗詳細の画面 https://example.com/a.png\n現状: 指摘 2 件を反映し、見た目の判定に合格した\n選択肢: A 展開する / B 修正する\n推奨: A。投稿が最初の表示範囲に入った\n影響: 未回答の間、展開を停止し、API の作業を進める\n未回答の場合: 展開を停止し、API の作業を進める\nこの方向で展開してよろしいですか\n",
	);
	assert.equal(six.status, 0, six.out);
	assert.doesNotMatch(six.out, /決着済み/);
	const seven = notice("07.md", "【FYI】Google ログインの証明書の期限が 1 月 10 日のため、更新の作業を開始した。\n");
	assert.equal(seven.status, 0, seven.out);
	assert.doesNotMatch(seven.out, /決着済み/);
});
test("通知は、検査に合格した本文だけを起動の入力に渡す", () => {
	const gh = fakeGh([["POST", "dispatches", ""]]);
	const bad = save("bad.md", "【判断】#843 を適用してよいか\n");
	assert.equal(
		cli("notify.mjs", ["--issue", "10", "--key", "a", "--body-file", bad], { ...gh.env, ...TERMS }).status,
		1,
	);
	assert.deepEqual(gh.log(), []);
	const good = save("ok.md", "【FYI】店舗詳細の見本の作成を開始した。12/26 15:00 に提出する\n");
	assert.equal(
		cli("notify.mjs", ["--issue", "10", "--key", "a", "--body-file", good], { ...gh.env, ...TERMS }).status,
		1,
		"【FYI】では通知しない",
	);
	const done = save(
		"done.md",
		"【完了】店舗詳細の改訂\n現在地: 4 画面のうち 1 画面\n完了: 見本の判定に合格した\n残り: 3 画面。12/26 15:00\n指摘の状態: 2 件とも確認待ち\n判断待ち: なし\nリンク: https://example.com/a\n",
	);
	const r = cli("notify.mjs", ["--issue", "10", "--key", "a", "--body-file", done], { ...gh.env, ...TERMS });
	assert.equal(r.status, 0, r.out);
	assert.equal(gh.log().length, 1);
});
test("チケットの作成と親への登録は、GraphQL を使わない", () => {
	const gh = fakeGh([
		["POST", "issues$", { id: 9001, number: 10, html_url: "https://github.com/o/r/issues/10" }],
		["POST", "issues/1/sub_issues$", {}],
		["GET", "issues/10/parent$", { number: 1 }],
	]);
	const file = save(
		"t.md",
		"**種別**: 運用\n**目標**: 維持\n\n## 目的\n\n検査を追加する\n\n## 受け入れ条件\n\n- [ ] 動作: 検査が実行される\n\n## 対象外\n\n画面\n",
	);
	const r = cli("ticket.mjs", ["create", "--parent", "1", "--title", "検査の追加", "--body-file", file], {
		...gh.env,
		...TERMS,
	});
	assert.equal(r.status, 0, r.out);
	const sub = gh.log().find((a) => a.some((x) => /issues\/1\/sub_issues$/.test(x)));
	assert.ok(sub.includes("sub_issue_id=9001"), "番号ではなく id を渡す");
	assert.ok(gh.log().every((a) => a[0] === "api" && !a.includes("graphql")));
});
