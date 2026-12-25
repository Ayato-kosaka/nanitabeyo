// 提出資料の検査。様式と順序は .claude/skills/acceptance-report/SKILL.md を正とする。
import { findStyle } from "./text.mjs";

export const REPORT_KINDS = ["受け入れ資料", "比較のページ", "仕様書", "決裁資料"];
/** 業務の流れの順。資料の場面は、この順に並べる */
export const FLOWS = {
	business: [
		"アカウントの作成",
		"招待と権限",
		"店舗の登録",
		"メニューと写真",
		"予約の受付",
		"当日の運用",
		"顧客",
		"分析",
		"一般向けアプリでの表示",
		"設定と解約",
	],
	consumer: ["初回の起動", "検索", "料理の提案", "店舗の提案", "店舗詳細", "予約", "投稿", "保存した料理", "設定"],
	site: ["紹介", "機能", "料金", "申し込み"],
};
/** 画面の一覧。担当の記憶ではなく、コードから取得する。read はリポジトリのファイルを返す */
export function screensOf(surface, read) {
	if (surface === "consumer") return JSON.parse(read("catalog/screens.json")).screens.map((s) => s.id);
	const files = [...read("app-business/app/routes.ts").matchAll(/"routes\/([\w/.$-]+)\.tsx"/g)].map((m) => m[1]);
	return files.filter((f) => !/layout$|^not-found|^dev\//.test(f) && f.startsWith("lp/") === (surface === "site"));
}
const strip = (html) =>
	html
		.replace(/<(script|style)[\s\S]*?<\/\1>/g, "")
		.replace(/<br\s*\/?>|<\/(?:p|h\d|li|tr|div|td|th|section|figure|figcaption)>/g, "\n")
		.replace(/<[^>]+>/g, "")
		.replace(/&nbsp;/g, " ")
		.replace(/&lt;/g, "<")
		.replace(/&gt;/g, ">")
		.replace(/&quot;/g, '"')
		.replace(/&amp;/g, "&");
const same = (a, b) => a && b && (a.startsWith(b) || b.startsWith(a));

/**
 * manifest: { kind, surface?, commit?, report, screens: [{ name, id?, omit? }], partial?（一部の画面だけとする理由）,
 *   scenes?: [{ flow, video, commit, caption, source_seconds }], feedback: [{ id, unresolved? }], forbidden?: [語], reference_links?: [URL] }
 * known: コードにある画面の一覧、duration: 録画の長さ（秒）を返す関数
 */
export function checkReport(manifest, html, { known = [], duration = () => 0 } = {}) {
	const e = [];
	const text = strip(html);
	const { kind, surface, screens = [], scenes = [], feedback, commit } = manifest;
	if (!REPORT_KINDS.includes(kind)) e.push(`kind: ${REPORT_KINDS.join("・")} のいずれかを書く`);
	const head = text.replace(/\s+/g, " ").trim().slice(0, 800);
	for (const word of kind === "決裁資料" ? ["目的"] : ["目的", "対象範囲", "所要時間"])
		if (!head.includes(word)) e.push(`冒頭に「${word}」が無い`);

	const headings = [...html.matchAll(/<h[1-4][^>]*>([\s\S]*?)<\/h[1-4]>/g)]
		.map((m) => strip(m[1]).trim())
		.concat([...text.matchAll(/^#{1,4} (.+)$/gm)].map((m) => m[1]));
	for (const h of headings) {
		if (
			kind !== "比較のページ" &&
			/変更点|改[訂版定](?:の)?(?:履歴|内容|箇所)|変更(?:の)?履歴|前(?:の|回)?版(?:から|との)|差分/.test(h)
		)
			e.push(`前の版からの変更点の見出しがある: ${h}。最新の内容だけを書く`);
		if (
			kind === "受け入れ資料" &&
			/判断が必要|ご?判断(?:いただき|の依頼|待ち)|決裁|監視|障害|調査の経緯|技術の説明/.test(h)
		)
			e.push(`受け入れの対象ではない内容の見出しがある: ${h}`);
		if ((manifest.forbidden ?? []).some((w) => h.includes(w))) e.push(`載せないと合意した内容の見出しがある: ${h}`);
	}
	for (const l of text.split("\n")) {
		if (kind === "決裁資料" && /検討中|要検討|未決定|未定|協議中|TBD/.test(l))
			e.push(`決定していない事項がある: ${l.trim().slice(0, 40)}`);
		else if (/作成中|未完成|TBD|TODO/.test(l) && !/\d{1,2}[/月:]\s?\d{1,2}/.test(l))
			e.push(`完成予定の日時が無い: ${l.trim().slice(0, 40)}`);
	}
	for (const m of html.matchAll(/<a\b[^>]*href=["'](?:#|\s*|javascript:[^"']*)["'][^>]*>([\s\S]*?)<\/a>/g))
		e.push(`リンク先が無い: ${strip(m[1]).trim()}`);
	for (const f of findStyle(text)) e.push(`${f.line} 行目「${f.word}」 → ${f.use}`);

	if (kind === "受け入れ資料" || kind === "比較のページ") {
		if (!screens.length) e.push("screens: 画面の一覧が空である");
		if (!feedback) e.push("feedback: 過去の指摘の一覧が無い。該当が無い場合は [] と書く");
	}
	for (const s of screens) if (!s.omit && !text.includes(s.name)) e.push(`画面が掲載されていない: ${s.name}`);
	for (const f of feedback ?? []) if (!f.unresolved && !text.includes(f.id)) e.push(`指摘の反映箇所が無い: ${f.id}`);
	if (kind === "比較のページ") {
		for (const word of ["本番", "基準画面", "変更後"]) if (!text.includes(word)) e.push(`比較の列「${word}」が無い`);
		if (!manifest.reference_links?.length) e.push("reference_links: 参考にした画面へのリンクが無い");
		for (const url of manifest.reference_links ?? [])
			if (!html.includes(url)) e.push("参考にした画面へのリンクが、資料に掲載されていない");
	}
	if (kind === "受け入れ資料") {
		if (!FLOWS[surface]) e.push(`surface: ${Object.keys(FLOWS).join("・")} のいずれかを書く`);
		if (!commit) e.push("commit: 提出する版のコミットが無い");
		if (!manifest.partial) {
			const covered = new Set(screens.map((s) => s.id));
			const missing = known.filter((id) => !covered.has(id));
			if (missing.length) e.push(`掲載も除外の理由も無い画面が ${missing.length} 件ある: ${missing.join("、")}`);
		}
		for (const s of screens) if (s.id && known.length && !known.includes(s.id)) e.push(`画面の一覧に無い: ${s.id}`);
	}
	let last = 0;
	for (const s of scenes) {
		const order = (FLOWS[surface] ?? []).indexOf(s.flow);
		if (order < 0) e.push(`業務の流れに無い区分である: ${s.flow}`);
		else if (order < last) e.push(`順序が業務の流れと異なる: 「${FLOWS[surface][last]}」の後に「${s.flow}」がある`);
		else last = order;
		if (!same(s.commit, commit)) e.push(`${s.video}: 撮影した版（${s.commit ?? "記載なし"}）が、提出する版と異なる`);
		if (!s.caption) e.push(`${s.video}: 場面の名称が無い`);
		for (const f of findStyle(s.caption ?? "")) e.push(`${s.video} の場面の名称「${f.word}」 → ${f.use}`);
		const seconds = duration(s.video);
		if (!(seconds > 0)) e.push(`${s.video}: 長さを取得できない`);
		else {
			if (seconds > 60) e.push(`${s.video}: ${Math.round(seconds)} 秒。上限は 60 秒とし、場面を分ける`);
			if (!s.source_seconds) e.push(`${s.video}: source_seconds（元の長さ）が無い`);
			else if (Math.abs(s.source_seconds / seconds - 1.5) > 0.08)
				e.push(`${s.video}: 再生速度が 1.5 倍ではない（${(s.source_seconds / seconds).toFixed(2)} 倍）`);
		}
	}
	return e;
}
