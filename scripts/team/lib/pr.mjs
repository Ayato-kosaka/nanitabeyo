// PR の本文・変更ファイル・子チケットの対応を検査する。
import { KINDS, SCREEN_KINDS } from "./brief.mjs";
import { byOwner, saysYes } from "./github.mjs";

const isTest = (f) => /\.(test|spec)\.|__tests__\/|\/dev\/|\.d\.ts$/.test(f);
/** 画面の見た目・文言を決める .ts の名前 */
const VIEW_TS =
	/(?:^|\/)(?:[\w-]*(?:texts?|messages?|formats?|cardsize|contentwidth|geometry|slots|sections|styles?|colou?rs?|theme|layout|icons?|labels?|words|copy|navigation|nav|constants)|screens|tokens|routes|use(?:ColorScheme|ThemeColor|LocaleFonts|ThemedStackScreenOptions|GuestLabel|PolicyWords))(?:\.web)?\.ts$/i;
const SCREENS = [
	[
		"site",
		/^lp-consumer\/(?:(?:src|public)\/|index\.html$|build\.mjs$)|^app-business\/app\/(?:routes|features)\/lp\/.*\.(?:tsx|css|ts)$|^app-business\/public\/lp/,
	],
	[
		"analytics",
		(f) =>
			/^app-business\/app\/(?:features\/analytics\/|routes\/.*analytics)/.test(f) &&
			(/\.(?:tsx|css)$/.test(f) || VIEW_TS.test(f)),
	],
	[
		"business-shared",
		(f) =>
			/^app-business\/(?:app\/(?:ui|shell|nav|lib)\/|app\/[^/]+$)/.test(f) &&
			(/\.(?:tsx|css)$/.test(f) || VIEW_TS.test(f)),
	],
	[
		"business",
		(f) =>
			/^app-business\/(?:app|public)\//.test(f) && (/\.(?:tsx|css|svg|png|jpe?g|webp)$/.test(f) || VIEW_TS.test(f)),
	],
	[
		"consumer",
		(f) =>
			/^app-expo\/(?:locales\/|features\/settings\/assets\/|constants\/(?!AdMob|Env|seoLocales)|assets\/)/.test(f) ||
			(/^app-expo\/(?:app|features|components|hooks)\//.test(f) && (/\.(?:tsx|css)$/.test(f) || VIEW_TS.test(f))),
	],
];
/** 画面のファイルが属する画面群。画面のファイルでない場合は null。business-shared は店舗管理画面と分析の共通部品 */
export const surfaceOf = (f) =>
	isTest(f) ? null : (SCREENS.find(([, m]) => (typeof m === "function" ? m(f) : m.test(f)))?.[0] ?? null);
export const isScreen = (f) => surfaceOf(f) !== null;
const isShared = (f) =>
	!isTest(f) &&
	/^(?:app-expo\/(?:components|lib|hooks|contexts|constants)\/|app-business\/app\/(?:ui|lib|shell|nav)\/|app-business\/app\/(?:tokens|app)\.css$|shared\/(?!prisma|supabase|contracts\/__tests__)|api\/src\/core\/)/.test(
		f,
	);
const isMigration = (f) => /^infra\/supabase\/migrations\/.*\.sql$/.test(f);
const isApi = (f) =>
	!isTest(f) && /^(?:api\/src\/v1\/|shared\/(?:api\/v1|contracts)\/).*\.ts$/.test(f) && !/\.module\.ts$/.test(f);
/** 見た目に関わる差分の行（要素・スタイル・文言） */
const VIEW_LINE =
	/^[+-].*(?:<\/?[A-Z][\w.]*[\s/>]|\b(?:flex|padding|margin|width|height|gap|color|backgroundColor|fontSize|fontWeight|borderRadius|position|className|style)\w*\s*[:=]|[ぁ-んァ-ヶ一-龥]{2,}["'`<])/;
/** 期限で消えず、版が固定された画像だけを認める（コミットの SHA、または evidence-collect.yml の実行番号を含む URL） */
const IMAGE =
	/https:\/\/(?:raw\.githubusercontent\.com\/[^\s)]+\/[0-9a-f]{40}\/|github\.com\/[^\s)]+\/(?:raw|blob)\/[0-9a-f]{40}\/|github\.com\/user-attachments\/assets\/|storage\.googleapis\.com\/nanitabeyo-public\/e2e-evidence\/[^\s)]+\/runs\/\d+\/)[^\s)"']+/g;

export const section = (body, name) =>
	body
		.replace(/\r/g, "")
		.match(new RegExp(`^#{2,4} ${name}[^\\n]*\\n([\\s\\S]*?)(?=^#{2,4} |(?![\\s\\S]))`, "m"))?.[1]
		?.replace(/<!--[\s\S]*?-->/g, "")
		.trim() ?? "";
/** `- 名前: 値`、または `**名前**: 値` */
export const line = (body, name) =>
	body
		.replace(/<!--[\s\S]*?-->/g, "")
		.match(
			new RegExp(`(?:^[-*\\s]*|\\s)\\**${name}\\**[ \\t]*[:：][ \\t]*([^\\s*][^\\n]*?)(?=[ \\t]{1,}\\*\\*|\\r?$)`, "m"),
		)?.[1]
		?.trim() ?? "";

/**
 * files: [{ path, status（A・M・D・R）, patch? }]、child: 子チケット（未取得の場合は undefined）、
 * comments: { URL: コメント }（assert-pr-body.mjs が取得する）、owner: オーナーのアカウント
 */
export function checkPr({ body = "", files = [], child, basis, comments = {}, owner }) {
	const e = [];
	const need = (ok, message) => ok || e.push(message);
	const paths = files.map((f) => f.path);
	const screens = files.filter((f) => isScreen(f.path));
	const images = (name) => section(body, name).match(IMAGE) ?? [];
	const change = section(body, "利用者に見える変化");
	const none = /^無し/.test(change);

	const no = Number(line(body, "子チケット").match(/#(\d+)/)?.[1]);
	need(no, "「子チケット: #番号」が無い");
	const kind = line(body, "変更の種類");
	need(KINDS.includes(kind), `「変更の種類:」に、${KINDS.join("・")} のいずれかを書く`);
	if (child && no) {
		need(child.state === "open", `子チケット #${no} が開いていない`);
		need(child.parent, `#${no} に親チケットが無い。子チケットの番号を書く`);
		need(/受け入れ条件/.test(child.body ?? ""), `#${no} に受け入れ条件が無い`);
		const listed = line(child.body ?? "", "種別");
		need(
			listed === kind,
			`子チケット #${no} の種別（${listed || "記載なし"}）と、変更の種類（${kind || "記載なし"}）が一致しない`,
		);
	}
	need(change, "「利用者に見える変化」の節が無い。変化が無い場合は「無し」と理由を書く");
	if (none) need(change.length >= 12, "「無し」とする理由を書く");
	if (!KINDS.includes(kind)) return e;

	if (kind !== "運用")
		need(
			/https:\/\//.test(section(body, "確認した結果")),
			"「確認した結果」の節に、受け入れ条件ごとの結果と証拠の URL を書く",
		);
	if (SCREEN_KINDS.includes(kind)) {
		need(screens.length || paths.some(isApi), `変更の種類が「${kind}」だが、画面のファイルが含まれていない`);
		const groups = [...new Set(screens.map((f) => surfaceOf(f.path)))].filter((s) => s !== "business-shared");
		need(groups.length <= 1, `複数の画面群（${groups.join("・")}）が含まれている。画面群ごとに PR を分ける`);
		need(
			images("変更前").length || (kind === "画面の変更" && /^新しい画面/.test(section(body, "変更前"))),
			"「変更前」の画像の URL（コミットの SHA、または evidence-collect.yml の実行番号を含むもの）が無い",
		);
		need(
			images("変更後").length,
			"「変更後」の画像の URL（コミットの SHA、または evidence-collect.yml の実行番号を含むもの）が無い",
		);
		const verdict = line(body, "デザインの判定").match(/^(\d+)-\d+\s*合格/);
		need(verdict && Number(verdict[1]) === no, `「デザインの判定: ${no || "子チケットの番号"}-回数 合格」が無い`);
		if (kind === "画面の修正") {
			const ref = Number(line(body, "根拠のチケット").match(/#(\d+)/)?.[1]);
			need(ref && ref !== no, "「根拠のチケット: #番号」に、合意済みの仕様または見本を記録したチケットを書く");
			if (basis === null) e.push(`根拠のチケット #${ref} を取得できない`);
		} else checkAcceptance(body, comments, owner, e);
	} else if (screens.length) {
		// 画面のファイルを含む内部の整理・不具合の修正。見た目が変わる場合は、画面の種別へ変更する
		need(
			none,
			`画面のファイルを変更し、利用者に見える変化がある。変更の種類を「画面の変更」または「画面の修正」とする`,
		);
		if (
			none &&
			screens.some(
				(f) =>
					/\.(?:css|json|png|jpe?g|webp|svg|html)$/.test(f.path) ||
					(f.patch ?? "").split("\n").some((l) => VIEW_LINE.test(l)),
			)
		)
			need(
				images("変更前").length && images("変更後").length,
				"見た目に関わる行を変更している。変化が無いことを示す「変更前」と「変更後」の画像の URL を書く",
			);
	}
	if (kind === "資料")
		need(
			paths.every((p) => /\.(?:md|mdx|png|jpe?g|webp|svg|pdf|mp4)$/.test(p)),
			"変更の種類が「資料」だが、文書以外のファイルが含まれている",
		);
	if (kind === "不具合") {
		need(section(body, "原因"), "「原因」の節に、誤りが生じる条件と箇所を書く");
		need(section(body, "同じ型の検索"), "「同じ型の検索」の節に、検索した内容、該当と非該当の件数、理由を書く");
		need(
			paths.some((p) => /\.(?:test|spec)\.|__tests__\/|^e2e-/.test(p)) || line(body, "試験を追加できない理由"),
			"不具合を再現する試験が含まれていない。追加できない場合は「試験を追加できない理由:」を書く",
		);
	}
	if (paths.some(isMigration)) {
		need(kind === "機能・データ", "DB の変更が含まれている。種別「機能・データ」の PR に分ける");
		need(section(body, "登録から表示までの対応表"), "DB を変更している。「登録から表示までの対応表」の節を書く");
	}
	if (paths.some(isApi)) {
		const response = section(body, "応答の変更");
		need(response, "API を変更している。「応答の変更」の節に、項目と並び順の変更の有無を書く");
		if (response && !/^無し/.test(response) && /並び順|表示順|順序|優先|件数/.test(response))
			need(kind === "画面の変更", "表示の順序または件数が変わる。変更の種類を「画面の変更」とする");
	}
	if (paths.some(isShared))
		need(
			section(body, "利用箇所"),
			"共通の部品・関数を変更している。「利用箇所」の節に、利用している画面と影響の有無を書く",
		);
	if (screens.some((f) => f.status === "D"))
		need(section(body, "移設の対応表"), "画面を削除している。「移設の対応表」の節に、削除前の項目と移設先を書く");
	return e;
}

/** 種別「画面の変更」の受け入れ。オーナー本人が、画像を示した通知の後に投稿したコメントだけを認める */
function checkAcceptance(body, comments, owner, e) {
	const shownUrl = line(body, "合否の依頼"),
		okUrl = line(body, "オーナーの受け入れ");
	const isUrl = (u) => /^https:\/\/github\.com\/\S+#issuecomment-\d+$/.test(u);
	if (!isUrl(okUrl))
		e.push("「オーナーの受け入れ:」に、オーナー本人の合格のコメントの URL を書く。「まだ」「不要」は認めない");
	if (!isUrl(shownUrl)) e.push("「合否の依頼:」に、画像を示して合否を求めた通知のコメントの URL を書く");
	if (!isUrl(okUrl) || !isUrl(shownUrl)) return;
	const ok = comments[okUrl],
		shown = comments[shownUrl];
	if (!ok) e.push("オーナーの受け入れのコメントを取得できない");
	else {
		if (!byOwner(ok, owner)) e.push("オーナーの受け入れが、オーナー本人の投稿ではない（統括の代理の投稿は認めない）");
		if (!saysYes(ok.body)) e.push("オーナーの受け入れのコメントに、合格の記載が無い、または修正の指示が含まれている");
	}
	if (!shown || shown.author !== "github-actions[bot]" || !/<!-- notify-owner:/.test(shown.body))
		e.push("合否の依頼のコメントが、notify-owner による通知ではない");
	else if (ok && Date.parse(ok.at) <= Date.parse(shown.at))
		e.push("オーナーの受け入れが、合否の依頼の後の投稿ではない");
}

/** CI の workflow への、課金される外部 API の追加。手動の実行に限る db-script-run.yml だけを許可する */
const PAID_API = /places\.googleapis\.com|maps\.googleapis\.com|\bPLACES_\w*API_KEY|GOOGLE_(?:PLACES|MAPS)_\w*KEY/;
export const findPaidApi = (files) =>
	files
		.filter(
			(f) =>
				f.status !== "D" &&
				/^\.github\/workflows\//.test(f.path) &&
				!/\/db-script-run\.yml$/.test(f.path) &&
				(f.patch ?? "").split("\n").some((l) => /^\+(?!\+\+)/.test(l) && !/^\+\s*#/.test(l) && PAID_API.test(l)),
		)
		.map((f) => `${f.path}: 課金される外部 API を CI に追加している。CI では実行しない`);
