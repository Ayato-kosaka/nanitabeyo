// 子チケットの本文と、親チケットの指示の台帳の検査。様式は .claude/rules/docs.md「チケットの本文」を正とする。
import { KINDS } from "./brief.mjs";
import { COMMENT_URL, byOwner, saysYes } from "./github.mjs";
import { line, section } from "./pr.mjs";

const DIRECTIVE = /D-\d[\d-]*\d/g;
const COMMIT = /\b(?=[0-9a-f]*\d)[0-9a-f]{7,40}\b/;
/** 表の行を、見出しの名称を持つオブジェクトにする */
export function table(text) {
	const cells = (l) =>
		l
			.trim()
			.replace(/^\||\|$/g, "")
			.split(/(?<!\\)\|/)
			.map((c) => c.trim());
	const lines = text.split("\n").filter((l) => /^\s*\|/.test(l));
	if (lines.length < 3) return [];
	const head = cells(lines[0]);
	return lines.slice(2).map((l) => Object.fromEntries(cells(l).map((c, i) => [head[i] ?? i, c])));
}
const criteriaOf = (body) =>
	section(body, "受け入れ条件")
		.split("\n")
		.filter((l) => /^\s*[-*] \[[ ~x]\]/.test(l));

/** 着手の条件 */
export function checkTicket({ body, state = "open", parent }) {
	const e = [];
	const need = (ok, message) => ok || e.push(message);
	const kind = line(body, "種別");
	const criteria = criteriaOf(body);
	const has = (name) => criteria.some((l) => new RegExp(`\\] *\\**${name}\\**\\s*[:：]`).test(l));
	need(state === "open", "チケットがクローズ済みである");
	need(parent, "親チケットが無い");
	need(KINDS.includes(kind), `「種別:」に、${KINDS.join("・")} のいずれかを書く`);
	need(
		/^(?:G-\d{4}Q[1-4]-\d+\b|維持)/.test(line(body, "目標")),
		"「目標:」に、目標の番号（例: G-2027Q1-1 / 指標: M2）または「維持」を書く（company スキル §1）",
	);
	need(section(body, "目的"), "「目的」の節が無い");
	need(criteria.length, "「受け入れ条件」に確認項目（- [ ]）が無い");
	need(section(body, "対象外") || line(body, "対象外"), "「対象外」が無い。該当が無い場合は「なし」と書く");
	if (["画面の変更", "機能・データ", "資料"].includes(kind))
		need(body.match(DIRECTIVE), "対応する指示の番号（D-日付-連番）が無い");
	if (kind === "画面の変更") {
		for (const name of ["動作", "見た目", "表示先"]) need(has(name), `受け入れ条件に「${name}:」の項目が無い`);
		need(
			section(body, "維持する事項")
				.split("\n")
				.filter((l) => /^\s*[-*] /.test(l)).length >= 3,
			"「維持する事項」を 3 件以上書く",
		);
		need(COMMIT.test(line(body, "基準のコミット")), "「基準のコミット:」に、本番で配信中のコミットを書く");
	}
	if (kind === "画面の修正")
		need(
			/#\d+/.test(line(body, "根拠のチケット")),
			"「根拠のチケット: #番号」に、合意済みの仕様または見本を記録したチケットを書く",
		);
	if (kind === "機能・データ") {
		const rows = table(section(body, "登録から表示までの対応表"));
		need(rows.length, "「登録から表示までの対応表」が無い");
		for (const r of rows)
			for (const [k, v] of Object.entries(r)) need(v, `対応表の「${Object.values(r)[0]}」の「${k}」が空欄である`);
	}
	if (kind === "不具合") need(section(body, "再現の手順"), "「再現の手順」の節が無い");
	if (kind === "資料")
		for (const name of ["読み手", "対象範囲", "載せない内容", "所要時間"])
			need(body.includes(name), `「${name}」の記載が無い`);
	return e;
}

/** クローズの条件。openPulls は、このチケットに対応する未マージの PR。comments は { URL: コメント } */
export function checkClose({ body, parent, openPulls = [], comments = {}, owner }) {
	const e = checkTicket({ body, parent }).filter((m) => m === "親チケットが無い" || /種別/.test(m));
	const need = (ok, message) => ok || e.push(message);
	const kind = line(body, "種別");
	const criteria = criteriaOf(body);
	need(criteria.length, "「受け入れ条件」に確認項目（- [ ]）が無い");
	for (const l of criteria) {
		need(/https:\/\//.test(l), `証拠の URL が無い: ${l.trim().slice(0, 60)}`);
		need(!/\[ \]/.test(l), `未完了の条件がある: ${l.trim().slice(0, 60)}`);
	}
	for (const p of openPulls) e.push(`未マージの PR がある: ${p}`);
	if (kind === "画面の変更" || kind === "画面の修正")
		need(/^\d+-\d+\s*合格/.test(line(body, "デザインの判定")), "「デザインの判定: 番号-回数 合格」が無い");
	if (kind === "画面の変更") {
		const url = line(body, "オーナーの受け入れ");
		const c = COMMENT_URL.test(url) ? comments[url] : undefined;
		need(
			c && byOwner(c, owner) && saysYes(c.body),
			"「オーナーの受け入れ:」に、オーナー本人の合格のコメントの URL が無い",
		);
	}
	if (kind === "不具合")
		for (const name of ["原因", "同じ型の検索"]) need(section(body, name), `「${name}」の節が無い`);
	return e;
}

/** 指示の台帳。childBody は番号から子の本文を返す（取得できない場合は null） */
export function checkLedger(body, childBody) {
	const rows = table(section(body, "指示の台帳"));
	if (!rows.length) return ["「指示の台帳」の表が無い"];
	const e = [];
	const seen = new Set();
	for (const r of rows) {
		const id = r["番号"] ?? "";
		const status = (r["状態"] ?? "").replaceAll("`", "");
		if (!/^D-\d[\d-]*\d$/.test(id)) e.push(`番号の書式が正しくない: ${id || "（空欄）"}`);
		if (seen.has(id)) e.push(`番号が重複している: ${id}`);
		seen.add(id);
		if (!r["要旨"]) e.push(`${id}: 要旨が無い`);
		if (!/\[[ ~x]\]/.test(status)) e.push(`${id}: 状態（[ ]・[~]・[x]）が無い`);
		const children = [...(r["担当の子"] ?? "").matchAll(/#(\d+)/g)].map((m) => m[1]);
		if (!children.length && !/^(?:対応しない|回答済み)（.{4,}）/.test(r["担当の子"] ?? ""))
			e.push(`${id}: 担当の子チケットが無い。対応しない場合は「対応しない（理由）」と書く`);
		for (const n of new Set(children)) {
			const child = childBody(n);
			if (child === null) e.push(`${id}: #${n} を取得できない`);
			else if (!child.includes(id)) e.push(`${id}: #${n} の本文に番号の記載が無い`);
		}
	}
	return e;
}
