// 委譲票の既定値と検査。check-brief.mjs とフックが import する。
// .claude/workflows/screen-change.js は import できないため、下の範囲を sync-workflows.mjs で転記し、一致を試験で確認する。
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
export { KINDS, PRINCIPLES, SCREEN_KINDS, checkBrief, withDefaults };
