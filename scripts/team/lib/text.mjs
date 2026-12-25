// 公開する文章・連絡・指示書に共通の検査。語を追加するときは、同じ種類の語も一緒に追加する。
// 機密の語（社名・戦略など）はここに書かない。非公開のファイルから読む。
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

/** [パターン, 置き換え先, 適用範囲（省略時はすべて。prose は指示書を除く）] */
export const STYLE_RULES = [
	[/(?<![矢旗調刻封実認])(?:目)?印(?=[をがはにのも、。」]|$)/u, "フラグ・ステータス・アイコン・確認用コード"],
	[/持ち出[しす]|自腹/u, "資金負担額（費用）・ダウンロード（データ）"],
	[/止める線|止めどき|止め時/u, "上限額・中止基準"],
	[/料金の形|仕入れ値/u, "料金体系・仕入単価"],
	[
		// 「」で引用した画面の文言、件数の単位（5 店）、複合語（来店・閉店・専門店・チェーン店）を除く
		/(?<![一-龥ァ-ヶー]|[\d０-９]\s?)店(?:(?=向け|側|選び)|(?![一-龥]))(?![^「」]*」)/u,
		"店舗（お店の画面 → 店舗管理画面、店の数 → 店舗数）",
	],
	[/ふつう|慎重(?=\s*[・／/、|｜]\s*(?:基本|標準|強気)|シナリオ|ケース|案)/u, "弱気・基本（シナリオ）、通常"],
	[
		// 目標・水準への到達を検出し、メール・通知・連絡などの到着を除く
		/(?:目標|水準|基準|上限|件数|人数|金額|率|割|黒字)[^。、]{0,8}(?:に|へ|まで)[はも]?届|(?<!行き|(?:メール|通知|連絡|荷物|書類|郵便|商品|返信|招待|回答|結果|報告|コード|メッセージ|領収書|請求書)[^。]{0,20})届(?:く|か[なず]|い[たて]|き[まや])/u,
		"到達・未達（目標・水準）、配信・表示（端末・利用者）",
	],
	[
		// 見直す・やり直す・取得し直すなどの複合動詞と、「」の引用を除く
		/作り直[さしすせそ]|(?<=^|[をがもはにで、。「\s]|全部|すぐ)直(?:[さしすせそりる]|っ[たて]|ら[なず])(?![^「」]*」)/u,
		"修正する・改訂する・再構築する",
	],
	[/(?<![一-龥])器(?![一-龥]|に盛)/u, "コンテナ・枠"], // 容器・食器・機器を除く
	[/(?<![一-龥]|落とし)穴(?![一-龥])/u, "脆弱性・不具合・欠落"], // 穴子・穴場を除く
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

/** 正当な用法と機械で区別できない語。文脈を目視で確認する */
export const STYLE_NOTES = [
	"店（引用と複合語は検出しない。地の文では「店舗」とする）",
	"届く（目標・水準は「到達・未達」、端末・利用者は「配信・表示」とする。メール・通知の到着には使ってよい）",
	"直す（引用と、漢字の直後の「直す」は検出しない。「修正する・改訂する・再構築する」とする）",
	"慎重・強気（シナリオの名称は「弱気・基本・強気」とする。態度を表す「慎重に」は使ってよい）",
	"器・穴（食器・穴子など、本来の意味に限る）",
	"口・棚（「エンドポイント・画面」「一覧・保管場所」の意味で使わない）",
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
/** 機密の語の一覧。PRIVATE_TERMS_FILE、$NB_PRIVATE_DIR/confidential-terms.txt の順に読む */
export function loadTerms(env = process.env) {
	const file =
		env.PRIVATE_TERMS_FILE ?? (env.NB_PRIVATE_DIR && path.join(env.NB_PRIVATE_DIR, "confidential-terms.txt"));
	if (!file || !existsSync(file)) return [];
	return readFileSync(file, "utf8")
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
	判断: [
		["背景", "対象", "現状"],
		["選択肢", "手順"],
		["推奨", "完了の確認方法"],
		["回答が無い場合", "未回答の場合", "影響"],
	],
	完了: [["現在地"], ["完了"], ["残り"], ["過去の指摘", "過去の指摘の状態", "指摘の状態"], ["判断待ち"], ["リンク"]],
};
/** オーナーへの連絡の様式。不合格の理由を返す */
export function checkNotice(text) {
	const problems = [];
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
	return problems;
}
