export const meta = {
	name: "screen-change",
	description:
		"nanitabeyo の画面の変更と修正を、委譲票の検査 → 審査 → 作成と計測 → 別の担当の判定 → 照合 の順で実行する",
	whenToUse:
		"nanitabeyo の一般向けアプリ・店舗管理画面・分析・紹介サイトの画面を作る、変える、または合意済みの仕様に戻すとき",
	phases: [
		{ title: "審査", detail: "委譲票を、指示の原文・原則・決着済みの事項と照合する（画面の変更）" },
		{
			title: "作成",
			detail: "見本では画面群ごとに 1 画面、展開では合格した見本に沿って作成し、比較画像と計測の結果を提出する",
		},
		{ title: "判定", detail: "作成者と別の担当が、名称を伏せた比較と、変更前との比較を行う" },
		{ title: "照合", detail: "指示の漏れと、操作の通しの確認（展開）" },
	],
};

// args: { mode: "sample" | "rollout" | "fix", briefs: [委譲票], repo: "/絶対パス", private_dir?: 非公開フォルダの絶対パス, rounds?: 判定の上限 }
//   sample = 種別「画面の変更」の見本、rollout = 合格後の展開、fix = 種別「画面の修正」
// 委譲票の項目は scripts/team/README.md を参照する。下の範囲は scripts/team/lib/brief.mjs からの転記であり、sync-workflows.mjs で更新する。
/* brief-check:start */
const KINDS = ["画面の変更", "画面の修正", "機能・データ", "不具合", "資料", "運用"];
const SCREEN_KINDS = ["画面の変更", "画面の修正"];
const RULE_FILE = {
	consumer: "consumer-app.md",
	business: "business-app.md",
	analytics: "business-app.md",
	site: "site.md",
};
/** 画面群ごとに適用する原則。CLAUDE.md §1 の表の「適用」と一致させる */
const PRINCIPLES = {
	consumer: ["P1", "P2", "P3", "P4", "P5", "P6", "P7", "P8", "P9", "P10"],
	business: ["P5", "P8", "P9", "P10"],
	analytics: ["P8", "P9", "P10"],
	site: ["P3", "P8", "P10"],
};
const filled = (v) =>
	typeof v === "string" ? v.trim().length > 0 : Array.isArray(v) ? v.length > 0 && v.every(filled) : v != null;
const flat = (v) =>
	v == null ? "" : Array.isArray(v) || typeof v === "object" ? Object.values(v).map(flat).join("\n") : String(v);
const arr = (v) => (v == null ? [] : [v].flat());
/** 基準画面との比較を合否に含める画面。ほかの画面では、差を改善点として記録する（screen-design スキル §7） */
const gated = (b) =>
	b.kind === "画面の変更" && (["site", "analytics"].includes(b.surface) || !arr(b.baseline?.images).length);
/** 画像または操作で確認する方法の無い受け入れ条件 */
const VAGUE = /公開(できる|可能な)?(水準|品質|レベル)|基準画面.{0,12}(劣|同等|以上|匹敵)|洗練され|プロの(水準|品質)/;

/** 種別と画面群から決まる項目を補う。記入済みの項目は変更しない。判定者と原則は、必須のものを加える */
function withDefaults(b) {
	const screen = SCREEN_KINDS.includes(b.kind);
	const role =
		{ 画面の変更: b.stage === "sample" ? "ui-designer" : "implementer", 資料: "report-writer" }[b.kind] ??
		"implementer";
	const judge = {
		画面の変更: [...(b.stage === "rollout" ? ["spec-gap-reviewer", "journey-critic"] : []), "design-judge", "owner"],
		画面の修正: ["design-judge"],
		資料: ["report-reader"],
		運用: ["CI"],
	}[b.kind] ?? ["spec-gap-reviewer"];
	const deliverables = {
		画面の変更: ["比較画像", "変更前後の画像"],
		画面の修正: ["変更前後の画像"],
		資料: ["資料", "画面と指摘の照合表"],
	}[b.kind] ?? ["受け入れ条件ごとの結果と証拠"];
	const rules = [screen && RULE_FILE[b.surface], b.kind === "機能・データ" && "data-model.md"]
		.filter(Boolean)
		.map((f) => `.claude/rules/${f}`);
	const union = (a, c) => [...new Set([...arr(a), ...c])];
	const out = {
		role,
		narrowing: ["不具合", "運用", "画面の修正"].includes(b.kind) ? "なし" : undefined,
		out_of_scope: "委譲票に記載の無い画面・機能",
		deliverables,
		...b,
	};
	out.judge = union(b.judge, judge);
	out.principles = union(
		b.principles,
		screen ? (PRINCIPLES[b.surface] ?? []) : b.kind === "機能・データ" ? ["P11"] : [],
	);
	out.read = union(b.read, rules);
	if (b.kind === "画面の修正") {
		out.stage = "fix";
		out.keep = b.keep ?? ["修正の対象を除く、変更前の画面の全要素"];
		out.acceptance = { appearance: "修正の対象を除き、変更前の画面と差が無い", display: b.screens, ...b.acceptance };
	}
	return out;
}

/** 不足と矛盾の一覧を返す。空であれば合格 */
function checkBrief(input) {
	if (!input || typeof input !== "object") return ["委譲票がオブジェクトではない"];
	const b = withDefaults(input);
	const e = [];
	const need = (ok, msg) => ok || e.push(msg);
	const id = (v) => Number.isInteger(v) && v > 0;
	const paths = (v) => arr(v).length > 0 && arr(v).every((p) => String(p).startsWith("/"));

	need(KINDS.includes(b.kind), `kind: ${KINDS.join("・")} のいずれかを指定する`);
	need(id(b.issue), "issue: 子チケットの番号を数値で指定する");
	need(filled(b.goal), "goal: 利用者にとっての到達点を 1 文で書く");
	need(filled(b.acceptance?.behavior), "acceptance.behavior: 動作の受け入れ条件を書く");
	need(!b.judge.includes(b.role), "judge: 作成者と判定者を同じにしない");
	need(
		b.principles.every((p) => /^P([1-9]|1[01])$/.test(p)),
		"principles: P1〜P11 の番号で書く",
	);
	if (!KINDS.includes(b.kind)) return e;

	const texts = arr(b.owner_text);
	const textOk = texts.every((t) => filled(t?.id) && filled(t?.text) && t.text.trim().length >= 8);
	if (["画面の変更", "機能・データ", "資料"].includes(b.kind)) {
		need(id(b.parent) && b.parent !== b.issue, "parent: 親チケットの番号を書く。子と同じ番号にしない");
		need(texts.length > 0, "owner_text: 指示の番号（id）と原文（text）を 1 件以上書く");
		need(
			filled(b.prior_decisions?.tickets) && filled(b.prior_decisions?.drive),
			"prior_decisions: 既存の決定を確認した結果を、チケット（tickets）と Google ドライブ（drive）のそれぞれについて書く",
		);
	}
	need(textOk, "owner_text: 指示の番号（id）と原文（text）を書く。要約だけにしない");
	need(
		b.narrowing === "なし" ||
			(arr(b.narrowing).length > 0 && arr(b.narrowing).every((n) => filled(n?.scope) && filled(n?.owner_confirmed))),
		"narrowing: 「なし」、または狭めた範囲（scope）とオーナーの確認の記録（owner_confirmed）を書く",
	);
	if (!["資料", "運用"].includes(b.kind)) need(paths(b.workdir), "workdir: 作業するワークツリーの絶対パスを書く");

	if (SCREEN_KINDS.includes(b.kind)) {
		need(b.surface in RULE_FILE, `surface: ${Object.keys(RULE_FILE).join("・")} のいずれかを指定する`);
		need(arr(b.screens).length > 0, "screens: 対象の画面を書く");
		need(/^[0-9a-f]{7,40}$/.test(b.baseline?.commit ?? ""), "baseline.commit: 本番で配信中のコミットの SHA を書く");
		need(
			paths(b.baseline?.images) || (b.kind === "画面の変更" && filled(b.baseline?.none_reason)),
			"baseline.images: 本番の画像を絶対パスで指定する。新しい画面では none_reason に理由を書く",
		);
		const references = gated(b) ? (b.surface === "site" ? 6 : 3) : 1;
		need(
			b.kind === "画面の修正" && !arr(b.reference_images).length
				? true
				: paths(b.reference_images) && new Set(arr(b.reference_images)).size >= references,
			"reference_images: 基準画面の画像を絶対パスで指定する。分析と新しい画面では 3 枚以上、紹介サイトでは幅 390 と 1440 で 3 枚ずつ、ほかは 1 枚以上とする",
		);
		need(
			!VAGUE.test(flat([b.acceptance?.behavior, b.acceptance?.appearance])),
			"acceptance: 「公開できる水準」「基準画面に劣らない」など、確認する方法の無い条件がある。確認する要素・位置・値を書く",
		);
		if (arr(b.reference_images).length)
			need(
				arr(b.reference_links).some((u) => /^https:\/\//.test(u)),
				"reference_links: 参考にした画面の URL を書く。提出用の非公開のページに記載する",
			);
		if (b.kind === "画面の修正")
			need(id(b.basis) && b.basis !== b.issue, "basis: 合意済みの仕様または見本を記録したチケットの番号を書く");
		else {
			need(["sample", "rollout"].includes(b.stage), "stage: sample または rollout を指定する");
			need(arr(b.keep).length >= 3, "keep: 維持する事項を 3 件以上書く");
			need(filled(b.acceptance?.appearance), "acceptance.appearance: 見た目の受け入れ条件を書く");
			need(
				filled(b.acceptance?.display),
				"acceptance.display: 登録した内容を表示する全画面を書く。該当しない場合は理由を書く",
			);
			if (b.stage === "sample") need(arr(b.screens).length === 1, "screens: 見本の段階では 1 画面だけにする");
			if (b.stage === "rollout")
				need(
					paths(b.approved_sample?.image) &&
						/^https:\/\/github\.com\/\S+#issuecomment-\d+$/.test(b.approved_sample?.record ?? ""),
					"approved_sample: オーナーが合格とした見本の画像（image）と、合格のコメントの URL（record）を書く",
				);
		}
		const asked = texts.map((t) => t?.text ?? "").join("\n");
		const plan = [b.goal, b.acceptance, b.deliverables].map(flat).join("\n");
		if (
			/若干|少しだけ|少し|だけ(改修|修正|変更)|軽く/.test(asked) &&
			/作り直|刷新|再構築|全面|ゼロから|一新/.test(plan)
		)
			e.push("goal: 指示は小幅の変更（若干・少し・だけ）だが、計画が全面の変更になっている");
		if (b.surface === "consumer") {
			if (/一般的な(飲食店|店舗|構成|画面)|業界標準|よくある構成/.test(plan))
				e.push("goal: 一般的な構成を基準にしている。本番の画面と原則を基準にする");
			if (/写真集|ヒーロー|(店舗|外観|内観|店内)の?(写真|画像)を?.{0,12}(主役|大き|最上部|上部|冒頭|全幅)/.test(plan))
				e.push("P3・P4・P5: 店舗の写真を主役にする記載がある");
			if (/クーポン(あり|有り)/.test(plan)) e.push("P8: 特典の内容ではなく、有無だけを表示する記載がある");
		}
	}
	if (b.kind === "機能・データ") {
		need(filled(b.keep), "keep: 維持する事項を書く");
		need(
			arr(b.data_flow).length > 0 &&
				arr(b.data_flow).every((r) => ["item", "input", "store", "display"].every((k) => filled(r?.[k]))),
			"data_flow: 項目ごとに、項目（item）・登録する画面（input）・保存先（store）・表示する全画面（display）を書く",
		);
	}
	if (b.kind === "不具合") {
		need(filled(b.reproduction), "reproduction: 再現の手順と、期待する動作を書く");
		need(filled(b.environment), "environment: 証拠を取得する環境を書く。端末の不具合を web の画像で判定しない");
	}
	if (b.kind === "資料")
		for (const k of ["purpose", "reader", "scope", "exclude", "order", "screens", "feedback_ids"])
			need(
				filled(b.report?.[k]) || (Array.isArray(b.report?.[k]) && ["screens", "feedback_ids"].includes(k)),
				`report.${k}: 目的・読み手・範囲・載せない内容・順序・画面の一覧・指摘の番号を書く`,
			);
	return e;
}
/* brief-check:end */
/* principles:start */
const PRINCIPLE_TEXT = {
	P1: "料理を先に提案し、その後に店舗を提案する。気分・要望の自由入力を設けない（店名による検索は対象外）",
	P2: "選択肢は料理 6 件・店舗 5 件まで。星評価の一覧、件数の比較、無限スクロールを設けない",
	P3: "主役は料理の写真・動画。最初の画面に料理を表示する。店舗名・ロゴ・店内の写真を主役にしない",
	P4: "店舗の画像は、料理の投稿（`dish_media`）のサムネイルから表示する。無い店舗は無いままとする",
	P5: "店舗の外観・内観の写真は任意とし、料理より後に置く",
	P6: "店舗の提案に重ねる文字は、店舗名・価格帯・一言の口コミ・特典の内容まで。詳しい情報は後の画面に置く",
	P7: "店舗の魅力は動画で伝える。SNS の投稿は公式の埋め込みで再生する",
	P8: "表示順を販売しない。クーポンや新店の検索を目的としない。特典は「ビール1杯無料」のように内容を書く",
	P9: "主要な操作は 1 画面に 1 つ。ブランド色 `#F05537` はその操作に使う",
	P10: "根拠の無い情報と空の情報を表示しない。数字・実績・導入事例を作らない",
	P11: "料理の写真は、登録元（利用者・店舗・SNS）を問わず `dish_media` に保存し、料理カテゴリーを必須とする",
};
/* principles:end */
// 次の値は、CLAUDE.md §3、design-judge.md、screen-design スキル §7、lib/screen.mjs と一致させる（試験で確認する）
const REDESIGN_AFTER = 2;
const ITEMS = ["主役", "目的", "情報の順序", "操作", "写真・画像", "色", "文字・余白", "文言", "完成度"];
const LOOK = ["主役", "情報の量と区画", "写真・図表", "色", "文字・余白", "完成度"];
const LOST_ITEMS = 3;
const LOST_SCREENS = 2;
const COLOR_FIRST = 0.4;

const input = typeof args === "string" ? JSON.parse(args) : (args ?? {});
const { mode, repo } = input;
if (!["sample", "rollout", "fix"].includes(mode)) throw new Error("mode は sample・rollout・fix のいずれかを指定する");
if (!Array.isArray(input.briefs) || input.briefs.length === 0) throw new Error("briefs: 委譲票が無い");
if (typeof repo !== "string" || !repo.startsWith("/")) throw new Error("repo: リポジトリの絶対パスを指定する");
const briefs = input.briefs.map((b) => (b && typeof b === "object" ? withDefaults(b) : {}));
const rounds = input.rounds ?? (mode === "fix" ? REDESIGN_AFTER : REDESIGN_AFTER * 2);

const rejected = briefs
	.map((b, i) => ({
		who: `${i + 1} 件目（#${b.issue ?? "番号なし"}）`,
		problems: checkBrief(b).concat(
			SCREEN_KINDS.includes(b.kind) ? [] : ["kind: このスクリプトは「画面の変更」と「画面の修正」だけを扱う"],
			b.stage === mode ? [] : [`mode（${mode}）と、委譲票の段階（${b.stage ?? "記載なし"}）が一致しない`],
		),
	}))
	.filter((r) => r.problems.length);
const repeated = (values) => new Set(values).size !== values.length;
if (mode === "sample" && repeated(briefs.map((b) => b.surface)))
	rejected.push({ who: "全体", problems: ["見本は、1 つの画面群につき 1 画面とする"] });
if (repeated(briefs.map((b) => b.workdir)))
	rejected.push({ who: "全体", problems: ["workdir が重複している。担当ごとに別のワークツリーを割り当てる"] });
if (rejected.length)
	throw new Error(
		"委譲票が不合格のため、起動しない\n" +
			rejected.map((r) => `${r.who}\n${r.problems.map((p) => "  - " + p).join("\n")}`).join("\n"),
	);

const str = { type: "string" };
const strs = { type: "array", items: str };
const pick = (...values) => ({ type: "string", enum: values });
const list = (properties) => ({ type: "array", items: obj(properties) });
function obj(properties) {
	return { type: "object", properties, required: Object.keys(properties) };
}
const AUDIT = obj({ verdict: pick("起動してよい", "差し戻し"), problems: strs, evidence: strs });
const MAKE = obj({
	status: pick("提出", "差し戻し"),
	preflight: obj({ missing: strs, conflicts: strs, images_opened: strs, rules_read: strs }),
	comparisons: list({
		width: { type: "number" },
		state: str,
		three: str,
		blinds: list({ reference: str, blind: str, changed: pick("A", "B") }),
	}),
	screenshots: strs,
	metrics: obj({ passed: { type: "boolean" }, output: str, color: { type: ["number", "null"] } }),
	alternatives: list({ name: str, image: str }),
	changed_files: strs,
	commit: str,
	conditions: list({ condition: str, result: pick("満たした", "一部", "満たしていない"), evidence: str }),
	remaining: strs,
});
const BLIND = obj({
	opened: strs,
	items: list({ item: pick(...LOOK), better: pick("A", "B", "同等"), where: str, reason: str }),
});
const BEFORE = obj({
	opened: strs,
	items: list({ item: pick(...ITEMS), result: pick("優れる", "同等", "劣る"), where: str, reason: str }),
	lost: strs,
	violations: strs,
	unresolved: strs,
	unverifiable: strs,
	weakest: strs,
});
const GAP = obj({ missing: strs, partial: strs, added: strs, unchecked: strs });
const JOURNEY = obj({ completed: { type: "boolean" }, blockers: strs, confusing: strs, not_shown: strs });

const sheet = (b) =>
	`委譲票（子チケット #${b.issue}、種別「${b.kind}」）\n\`\`\`json\n${JSON.stringify(b, null, 2)}\n\`\`\``;
const mustOpen = (b) => [...arr(b.baseline.images), ...arr(b.reference_images), ...arr(b.approved_sample?.image)];
const bullet = (lines) => lines.map((l) => `- ${l}`).join("\n");

function makePrompt(b, reasons, redesign) {
	const compare = arr(b.reference_images).length
		? `NB_PRIVATE_DIR=${input.private_dir ?? "<非公開フォルダ>"} node scripts/team/compare-screens.mjs --name ${b.issue}-<幅> --width <幅> --before <変更前> --reference <基準画面 1> --reference <基準画面 2> --after <変更後> ${arr(
				b.reference_links,
			)
				.map((l) => `--link ${l}`)
				.join(" ")}`
		: "";
	return [
		`作業するワークツリー: ${b.workdir}（この場所以外を変更しない）。相対パスは ${repo} を起点とする。`,
		`着手の前に、次をすべて Read ツールで開き、開いたパスを images_opened と rules_read に書く。\n${bullet([...b.read, ...mustOpen(b)])}`,
		"不足、または原則・決着済みの事項との矛盾がある場合は、コードを変更せず、status を「差し戻し」として列挙する。",
		compare &&
			`作成中は 30 分ごと、および提出の前に、比較画像を作成して開く。--reference には、幅が同じ基準画面をすべて指定する。出力の three・blinds を comparisons に書く。\n${compare}`,
		`提出の前に、比較する幅ごとに計測し、結果を metrics に書く。color は、紹介サイトでは出力の color.first の最小値、ほかの画面群では null とする。\nnode scripts/team/measure-screen.mjs --url <URL> --surface ${b.surface} --width <幅>\n料理の画像には識別子（data-media="dish" など）を付ける。料理を表示しない画面では --no-dish <理由> を付ける。`,
		redesign &&
			"判定が続けて不合格である。部分の修正を止め、**構成の異なる案を 2 つ以上**作成して比較し、最も良い案を提出する。各案の名称と画像を alternatives に書く。",
		reasons.length && `前回の不合格の理由（すべて解消する）:\n${bullet(reasons)}`,
		sheet(b),
	]
		.filter(Boolean)
		.join("\n\n");
}
/** 判定に進む前に、作成の工程を実施したことを確認する */
function unprepared(b, made, redesign) {
	const out = [];
	for (const p of mustOpen(b))
		if (!made.preflight.images_opened.some((o) => o.includes(p))) out.push(`画像を開いていない: ${p}`);
	for (const r of b.read)
		if (!made.preflight.rules_read.some((o) => o.includes(r))) out.push(`規則を開いていない: ${r}`);
	if (!made.screenshots.length) out.push("変更後の画像が無い");
	const references = arr(b.reference_images);
	if (references.length && !made.comparisons.length) out.push("基準画面との比較画像が無い");
	const swapped = (c, r) => ["A", "B"].every((side) => c.blinds.some((x) => x.reference === r && x.changed === side));
	const needed = !references.length ? 0 : gated(b) ? 3 : 1;
	for (const c of made.comparisons) {
		const ready = references.filter((r) => swapped(c, r)).length;
		if (ready < needed)
			out.push(
				`左右を入れ替えた比較画像が不足（${c.width}px・${c.state}）: ${ready} 枚。必要な基準画面は ${needed} 枚`,
			);
	}
	for (const r of references)
		if (made.comparisons.length && !made.comparisons.some((c) => swapped(c, r)))
			out.push(`比較に使用していない基準画面がある: ${r}`);
	if (!made.metrics.passed) out.push(`計測が不合格: ${made.metrics.output}`);
	if (b.surface === "site" && !(made.metrics.color >= COLOR_FIRST))
		out.push(`最初の画面の色の付いた面が ${COLOR_FIRST * 100}% 未満、または未計測: ${made.metrics.color}`);
	if (redesign && made.alternatives.length < 2) out.push("構成の異なる案が 2 つ以上作成されていない");
	return out;
}
/** 判定役を起動する。渡した画像をすべて開き、全項目に回答した場合だけ有効とし、無効な場合は 1 回だけ再判定する */
async function judge(prompt, images, schema, items, label) {
	let invalid = "";
	for (let i = 0; i < 2; i++) {
		const v = await agent(prompt + (invalid && `\n\n前回の判定は無効である: ${invalid}`), {
			agentType: "design-judge",
			schema,
			phase: "判定",
			label,
		});
		if (!v) return null;
		const closed = images.filter((p) => !v.opened.some((o) => o.includes(p)));
		const absent = items.filter((n) => !v.items.some((x) => x.item === n));
		if (!closed.length && !absent.length) return v;
		invalid = [...closed.map((p) => `画像を開いていない: ${p}`), ...absent.map((n) => `回答が無い: ${n}`)].join("、");
	}
	return null;
}
/** 操作を確認する役割の既定値。委譲票の persona で変更できる */
const PERSONA = {
	consumer: "友人との食事の店舗を決める利用者",
	business: "予約の電話を受けながら操作する店舗の担当者",
	analytics: "前日までの営業の結果を確認する店舗の責任者",
	site: "紹介サイトを初めて閲覧する人。店舗向けのサイトでは、導入を検討する飲食店の経営者",
};
const criteria = (b) => bullet([b.acceptance.appearance, b.acceptance.behavior].map(flat).filter(Boolean));

/** 左右を入れ替えた 2 回の判定で、2 回とも変更後が劣る項目 */
const losing = (rows) =>
	LOOK.filter((item) =>
		rows.every(({ changed, v }) => {
			const { better } = v.items.find((x) => x.item === item);
			return better !== "同等" && better !== changed;
		}),
	);

/** 合否は、判定役の結論ではなく、項目の回答から計算する。null は判定不能 */
async function verdict(b, made, round) {
	const before = arr(b.baseline.images);
	const after = made.screenshots;
	const sample = arr(b.approved_sample?.image);
	const [compared, regression] = await parallel([
		// 名称を伏せた比較。どちらが変更後であるかを伝えない
		() =>
			parallel(
				made.comparisons.flatMap((c) =>
					c.blinds.map((x, i) => async () => ({
						at: `${c.width}px・${c.state}`,
						...x,
						v: await judge(
							`比較の方法: A と B の比較\n画像: ${x.blind}\n画面群: ${b.surface}\n1 枚の画像の左右に並んだ A と B を、次の見た目の項目ごとに比較する: ${LOOK.join("、")}`,
							[x.blind],
							BLIND,
							LOOK,
							`基準との比較 #${b.issue}（${round} 回目、${c.width}px、${i + 1}）`,
						),
					})),
				),
			),
		() =>
			judge(
				`比較の方法: 変更前と変更後の比較\n画面群: ${b.surface}\n画面の目的: ${b.goal}\n適用する原則:\n${bullet(b.principles.map((p) => `${p}: ${PRINCIPLE_TEXT[p]}`))}\n変更前（本番）の画像: ${before.length ? before.join("、") : `無し（${b.baseline.none_reason}）。変更後の画像だけで、原則と受け入れ条件を判定する。項目は空とする`}\n変更後の画像: ${after.join("、")}${sample.length ? `\n合格した見本の画像: ${sample.join("、")}。構成と部品が見本と異なる点は、未達の受け入れ条件として挙げる` : ""}\n受け入れ条件:\n${criteria(b)}\n項目: ${ITEMS.join("、")}`,
				[...before, ...after, ...sample],
				BEFORE,
				before.length ? ITEMS : [],
				`変更前との比較 #${b.issue}（${round} 回目）`,
			),
	]);
	if (!regression || compared.some((r) => !r?.v)) return null;
	const at = (x) => `${x.item}: ${x.where}。${x.reason}`;
	const reasons = [];
	const improvements = [];
	for (const place of new Set(compared.map((r) => r.at))) {
		const here = compared.filter((r) => r.at === place);
		const behind = [...new Set(here.map((r) => r.reference))]
			.map((reference) => {
				const rows = here.filter((r) => r.reference === reference);
				const items = losing(rows);
				const details = rows[0].v.items.filter((x) => items.includes(x.item)).map(at);
				return {
					count: items.length,
					text: `基準画面に劣る（${place}、${reference.split("/").pop()}。変更後は ${rows[0].changed}）。${details.join(" ")}`,
				};
			})
			.filter((x) => x.count);
		const failed = gated(b) && behind.filter((x) => x.count >= LOST_ITEMS).length >= LOST_SCREENS;
		(failed ? reasons : improvements).push(...behind.map((x) => x.text));
	}
	reasons.push(
		...regression.items.filter((x) => x.result === "劣る").map((x) => `変更前に劣る。${at(x)}`),
		...regression.lost.map((x) => `変更前から失われた要素: ${x}`),
		...regression.violations.map((x) => `原則の違反: ${x}`),
		...regression.unresolved.map((x) => `受け入れ条件が未達: ${x}`),
	);
	return { reasons, notes: { improvements, unverifiable: regression.unverifiable, weakest: regression.weakest } };
}

const results = await pipeline(
	briefs,
	async (b) =>
		mode === "fix"
			? { verdict: "起動してよい", problems: [] }
			: agent(`次の委譲票を審査する。リポジトリは ${repo}。\n\n${sheet(b)}`, {
					agentType: "brief-auditor",
					schema: AUDIT,
					phase: "審査",
					label: `審査 #${b.issue}`,
				}),
	async (audit, b) => {
		if (!audit || audit.verdict !== "起動してよい" || audit.problems.length)
			return { issue: b.issue, status: "委譲票の差し戻し", audit };
		const history = [];
		let reasons = [];
		let made = null;
		for (let round = 1; round <= rounds; round++) {
			const redesign = mode !== "fix" && round > REDESIGN_AFTER;
			made = await agent(makePrompt(b, reasons, redesign), {
				agentType: b.role,
				schema: MAKE,
				phase: "作成",
				label: `作成 #${b.issue}（${round} 回目）`,
			});
			if (!made) return { issue: b.issue, status: "作成の中断", history };
			if (made.status === "差し戻し")
				return { issue: b.issue, status: "担当からの差し戻し", preflight: made.preflight, history };
			reasons = unprepared(b, made, redesign);
			let notes = {};
			if (!reasons.length) {
				const v = await verdict(b, made, round);
				if (!v) return { issue: b.issue, status: "判定不能", made, history };
				({ reasons, notes } = v);
			}
			history.push({ round, commit: made.commit, reasons, ...notes });
			log(`#${b.issue} ${round} 回目: 不合格の理由 ${reasons.length} 件`);
			if (!reasons.length)
				return { issue: b.issue, status: "合格", verdict: `${b.issue}-${round} 合格`, ...notes, made, history };
		}
		return { issue: b.issue, status: "不合格", reasons, made, history };
	},
	async (r, b) => {
		if (r?.status !== "合格") return r;
		if (mode === "sample")
			return {
				...r,
				page: {
					変更前: arr(b.baseline.images),
					基準画面: arr(b.reference_images),
					参考にした画面: arr(b.reference_links),
					変更後: r.made.screenshots,
					比較画像: r.made.comparisons.map((c) => c.three),
					改善点: r.improvements,
					確認できない事項: r.unverifiable,
				},
			};
		if (mode === "fix") return r;
		const persona = b.persona ?? PERSONA[b.surface];
		const [gap, journey] = await parallel([
			() =>
				agent(
					`指示の台帳と受け入れ条件を、動作するコードと照合する。リポジトリは ${b.workdir}。\n指示: ${JSON.stringify(b.owner_text)}\n受け入れ条件: ${JSON.stringify(b.acceptance)}\n子チケット: #${b.issue}`,
					{ agentType: "spec-gap-reviewer", schema: GAP, phase: "照合", label: `漏れ #${b.issue}` },
				),
			() =>
				agent(`役割: ${persona}\n達成したいこと: ${b.goal}\n画像（この順に開く）: ${r.made.screenshots.join("、")}`, {
					agentType: "journey-critic",
					schema: JOURNEY,
					phase: "照合",
					label: `操作 #${b.issue}`,
				}),
		]);
		const clear =
			gap &&
			journey &&
			![gap.missing, gap.partial, gap.added, journey.blockers].some((x) => x.length) &&
			journey.completed;
		return { ...r, status: clear ? "合格" : "照合で不合格", gap, journey };
	},
);
const done = results.map((r, i) => r ?? { issue: briefs[i].issue, status: "異常終了" });
const NEXT = {
	sample:
		"30 分以内に、page の画像を横に並べ、参考にした画面と改善点を付けた非公開のページを、1 画面ずつオーナーへ送る。合格を得るまで、同じ画面群のほかの画面に着手しない",
	rollout:
		"判定の記録を保存し、改善点を付けた完成版の比較のページをオーナーへ送る。合格のコメントを得てから、PR を main に反映する",
	fix: "変更前後の画像と、根拠のチケットを PR に記載する。オーナーへは事後に報告する",
};
return {
	next: NEXT[mode] + "。合格以外は、理由を子チケットに登録する",
	passed: done.filter((r) => r.status === "合格").map((r) => r.issue),
	results: done,
};
