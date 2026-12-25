// 公開する文章・連絡・指示書に共通の検査。語を追加するときは、同じ種類の語も一緒に追加する。
// 機密の語（社名・戦略など）はここに書かない。非公開のファイルまたは Actions の secret から読む。
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { matchDecided } from "./decided.mjs";

/** [パターン, 置き換え先, 適用範囲（省略時はすべて。prose は指示書を除く）] */
export const STYLE_RULES = [
	[/(?<![矢旗調刻封実認])(?:目)?印(?=[をがはにのも、。」]|$)/u, "フラグ・ステータス・アイコン・確認用コード"],
	[/持ち出[しす]|自腹/u, "資金負担額（費用）・ダウンロード（データ）"],
	[/止める線|止めどき|止め時/u, "上限額・中止基準"],
	[/料金の形|仕入れ値/u, "料金体系・仕入単価"],
	[/お店の画面|店の数/u, "店舗管理画面・店舗数"],
	[/つまんで|おごり|おごって/u, "ドラッグして・無料"],
	[
		/土台|持ち場|仕掛け(?!人)|(?<=[ぁ-ん一-龥])の棚(?![卸])|の口(?=[をがはにで、。])/u,
		"基盤・担当範囲・仕組み・一覧・エンドポイント",
	],
	[/触れる画面|聞くこと|読むとき/u, "動作確認環境・確認事項・参照時期"],
	[/叩(?:く|いて|き台|け)|踏(?:んだ|んで|む前|むまで|ませ)|潰(?:す|した|し切)|殴/u, "呼び出す・発生する・解消する"],
	[/嘘をつ|たちが悪|腐る|太らせ|息を吹き返|血を通わせ/u, "比喩・擬人化を使わない表現"],
	[/ざっくり|サクッと|ガツン|がっつり|めっちゃ|めちゃ|ミソ|キモは|肝は/u, "概算・短時間・重点的に・要点"],
	[/ですね(?=[。、」]|$)|ましょう(?=[。」]|$)|してみて|ちゃんと|とりあえず/u, "書き言葉"],
	[/クーポン(?:あり|有り)(?!」?(?:ではな|とは(?:書|表示)|だけ))/u, "特典の内容（例: ビール1杯無料）", "prose"],
	[/[«»]/u, "「」"],
	[/(?:\p{Extended_Pictographic}\uFE0F|\p{Emoji_Presentation})/u, "絵文字を使わない"],
];

/** 公開リポジトリに書かないもの。種類だけを報告し、内容は表示しない */
const PRIVATE_RULES = [
	[
		"認証情報",
		/-----BEGIN [A-Z ]*PRIVATE KEY|\b(?:ghp|gho|ghs|github_pat)_[A-Za-z0-9_]{20,}|\bAKIA[0-9A-Z]{16}\b|\bsk-[A-Za-z0-9_-]{20,}/,
	],
	[
		"非公開の資料の URL",
		/https:\/\/(?:docs|drive|sheets)\.google\.com\/(?!about)|https:\/\/claude\.ai\/(?:code\/|public\/)?artifacts?\/|https:\/\/[a-z0-9-]+\.slack\.com\/archives/i,
	],
	["電話番号", /(?<!\d)0[5789]0-?\d{4}-?\d{4}(?!\d)/],
	[
		"メールアドレス",
		/[\w.+-]+@(?!example\.|users\.noreply\.github|noreply\.|anthropic\.com)[\w-]+\.(?:com|co\.jp|jp|net|org)\b/,
	],
	["金額", /(?:\d[\d,.]*\s*(?:億|万|千)?円|[¥￥]\s?\d)/],
];

/** 行数を保ったまま、コード・コメント・リンク先を検査の対象から除く */
const prose = (text) =>
	["```[\\s\\S]*?```", "<!--[\\s\\S]*?-->", "`[^`\\n]*`", "https?://[^\\s)>\"'）]+"].reduce(
		(t, p) => t.replace(new RegExp(p, "g"), (m) => m.replace(/[^\n]/g, " ")),
		text,
	);

export function findStyle(text, scope = "prose") {
	return prose(text)
		.split("\n")
		.flatMap((line, i) =>
			STYLE_RULES.flatMap(([pattern, use, only]) => {
				const hit = (!only || only === scope) && line.match(pattern);
				return hit ? [{ line: i + 1, word: hit[0], use }] : [];
			}),
		);
}

const normalize = (s) => s.normalize("NFKC").toLowerCase().replace(/\s+/g, "");
/** 機密の語の一覧。環境変数、PRIVATE_TERMS_FILE、$NB_PRIVATE_DIR/confidential-terms.txt の順に読む */
export function loadTerms(env = process.env) {
	const file =
		env.PRIVATE_TERMS_FILE ?? (env.NB_PRIVATE_DIR && path.join(env.NB_PRIVATE_DIR, "confidential-terms.txt"));
	const raw = env.CONFIDENTIAL_TERMS || (file && existsSync(file) ? readFileSync(file, "utf8") : "");
	return raw
		.split("\n")
		.map((t) => t.trim())
		.filter((t) => t.length >= 2 && !t.startsWith("#"));
}
export function findPrivate(text, terms = [], allow = []) {
	const needles = terms.map(normalize);
	return text.split("\n").flatMap((line, i) => {
		const kinds = PRIVATE_RULES.filter(([kind, pattern]) => !allow.includes(kind) && pattern.test(line)).map(
			([kind]) => kind,
		);
		if (needles.some((t) => normalize(line).includes(t))) kinds.push("機密の語");
		return kinds.map((kind) => ({ line: i + 1, kind }));
	});
}
/** 差分（git diff --unified=0）の追加行を検査し、ファイルと行番号を返す */
export function findPrivateInDiff(diff, terms = [], allow = []) {
	const found = [];
	let file = "",
		no = 0;
	for (const l of diff.split("\n")) {
		if (l.startsWith("+++ ")) file = l.replace(/^\+\+\+ (?:b\/)?/, "");
		else if (l.startsWith("@@")) no = Number(l.match(/\+(\d+)/)?.[1] ?? 0);
		else if (l.startsWith("+")) {
			for (const f of findPrivate(l.slice(1), terms, allow)) found.push({ file, line: no, kind: f.kind });
			no++;
		}
	}
	return found;
}

/** 番号だけの記載（#123）。説明と URL の両方がある場合は合格とする */
export function findBareNumbers(text) {
	const out = [];
	for (const line of text.split("\n"))
		for (const [, n] of new Set(line.matchAll(/(?<![\w/&])#(\d{1,6})\b/g))) {
			if (!new RegExp(`/(?:issues|pull)/${n}\\b`).test(text)) out.push(`#${n}: URL が無い`);
			const words = line
				.replace(/https?:\/\/[^\s)）]+/g, "")
				.replace(/【[^】]*】/g, "")
				.replace(/[^\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/gu, "");
			if (words.length < 10) out.push(`#${n}: 内容の説明が無い`);
		}
	return [...new Set(out)];
}

const label = (text, names) =>
	names.some((n) => new RegExp(`^[-*\\s]*\\**${n}\\**\\s*[:：]\\s*\\**\\s*\\S`, "m").test(text));
const REQUIRED = {
	判断: [["背景", "対象", "現状"], ["選択肢"], ["推奨"], ["回答が無い場合", "未回答の場合", "影響"]],
	完了: [["現在地"], ["完了"], ["残り"], ["過去の指摘", "過去の指摘の状態", "指摘の状態"], ["判断待ち"], ["リンク"]],
};
/** オーナーへの連絡。problems は不合格の理由、notes は確認が必要な事項 */
export function checkNotice(text) {
	const problems = [],
		notes = [];
	const lines = text.split("\n").filter((l) => l.trim());
	const kind = lines[0]?.match(/^【(FYI|判断|完了)】/)?.[1];
	if (!kind) problems.push("先頭に【FYI】【判断】【完了】のいずれかが無い");
	if (kind === "FYI" && lines.length > 2) problems.push(`【FYI】は 2 行以内とする（現在 ${lines.length} 行）`);
	if (lines.length > 15) problems.push(`15 行以内とする（現在 ${lines.length} 行）`);
	for (const names of REQUIRED[kind] ?? [])
		if (!label(text, names)) problems.push(`【${kind}】に「${names[0]}:」が無い`);
	if ((text.match(/【判断】/g) ?? []).length > (kind === "判断" ? 1 : 0))
		problems.push("【判断】は、1 通に 1 件とし、独立した連絡とする");
	if ((kind === "判断" || kind === "完了") && !/https:\/\//.test(text)) problems.push("確認する対象の URL が無い");
	if (
		kind === "完了" &&
		/(?:OTA|リリース|本番|プレビュー).{0,12}(?:配信|更新|反映)し|リリースし/.test(text) &&
		!/\b(?=[0-9a-f]*\d)[0-9a-f]{7,40}\b/.test(text)
	)
		problems.push("配信の報告に、短縮コミット ID が無い");
	problems.push(...findBareNumbers(text));
	const changed = /(?:前提の変更|見直す条件)\s*[:：]\s*\S{4,}/.test(text);
	for (const d of matchDecided(text))
		(kind === "判断" && !changed ? problems : notes).push(
			`決着済みの事項に該当する可能性がある（${d.id}）。.claude/rules/decided.md を確認し、見直す条件が発生した場合だけ「前提の変更:」を書く`,
		);
	return { problems, notes };
}
