import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * 画面を「1 枚の面」に保つ検査（docs/design-guidelines.md §3）。
 *
 * 次の 3 つを、下の許可リストに無いファイルで見つけたら落とす。
 *   1. 影の直書き（shadow*・elevation・boxShadow・dropShadow・textShadow*、CSS の box-shadow・text-shadow・drop-shadow）
 *   2. constants/Elevation.ts が公開する影の使用。名前はファイルから読むので、値を足しても対象に入る
 *   3. 名前が Card で終わる部品の定義と、react-native-paper の Card の読み込み
 * react-native-paper と TrueSheet の既定の影、影の無い枠の箱は、この検査では見つけられない。
 *
 * 許可リストは「ファイル: [件数, 理由]」。件数が増えても減っても落ち、理由の無い行も落ちる。
 * 内容を囲む箱に影を付けたいときは、許可を足さずに components/Section.tsx と 1px の罫線を使う。
 *
 *   node ./scripts/assert-flat-surfaces.mjs            検査する
 *   node ./scripts/assert-flat-surfaces.mjs --selftest 検査が働いていることを確かめる
 */

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SCAN_DIRS = ["app", "features", "components", "contexts", "hooks", "lib", "constants"];
const SKIP_DIRS = new Set(["node_modules", "__tests__", "__mocks__"]);
/** 影の値の正本。ここだけは直書きしてよい */
const SOURCE_OF_TRUTH = "constants/Elevation.ts";

const SHADOW_KEYS =
	"shadow(?:Color|Offset|Opacity|Radius)|elevation|boxShadow|dropShadow|textShadow(?:Color|Offset|Radius)?";
/** 影の値の名前。正本から読む */
const SHADOW_NAMES = [
	...readFileSync(path.join(appRoot, SOURCE_OF_TRUTH), "utf8").matchAll(/^export const (\w+)/gm),
].map((match) => match[1]);
if (SHADOW_NAMES.length === 0) {
	console.error(`assert-flat-surfaces: ${SOURCE_OF_TRUTH} から影の名前を読めません`);
	process.exit(1);
}
/** 影の値の使用。`as` で付けた別名の使用も数え、読み込みの行そのものは数えない */
const shadowUses = (text) => {
	const imports = [...text.matchAll(/\bimport\b[^;"']*?\bfrom\s*["'][^"']+["']/g)];
	const names = new Set(SHADOW_NAMES);
	for (const [statement] of imports)
		for (const [, name, alias] of statement.matchAll(/\b(\w+)\s+as\s+(\w+)/g))
			if (SHADOW_NAMES.includes(name)) names.add(alias);
	return [...text.matchAll(new RegExp(`\\b(?:${[...names].join("|")})\\b`, "g"))].filter(
		({ index }) => !imports.some((found) => index >= found.index && index < found.index + found[0].length),
	);
};

const RULES = {
	rawShadow: {
		label: "影の直書き",
		// 値の指定（引用符付きのキーを含む）、`{ elevation }` の省略記法、CSS の文字列
		pattern: new RegExp(
			`\\b(?:${SHADOW_KEYS})["']?\\s*[:=](?!=)|(?<=[{,]\\s*)(?:${SHADOW_KEYS})(?=\\s*[,}])|\\b(?:box|text)-shadow\\s*:|\\bdrop-shadow\\(`,
			"g",
		),
		allow: {
			"constants/PaperTheme.ts": [2, "react-native-paper のテーマの型が要求する色の表。影ではない"],
			"features/dishCategories/components/DishCategoryCardExpandTransition.tsx": [
				1,
				"Android で最前面に描くための重なり順。画面全体を覆うので影は見えない",
			],
		},
	},
	overlay: {
		label: "constants/Elevation.ts の影の使用",
		find: shadowUses,
		allow: {
			"app/[locale]/(tabs)/my-dishes/index.tsx": [1, "一覧と地図の上に重なる追加の丸いボタン"],
			"app/[locale]/(tabs)/my-dishes/select-restaurant.tsx": [1, "地図の上に重なる店の確認"],
			"app/[locale]/(tabs)/profile/search-results.tsx": [1, "地図の上の閉じるボタン"],
			"app/[locale]/(tabs)/search/result.tsx": [2, "地図の上の閉じるボタンと共有ボタン"],
			"app/[locale]/contribution-tasks/dish-category-manual-image-supply.tsx": [2, "写真の上の文字"],
			"app/[locale]/contribution-tasks/dish-category-manual-text-supply.tsx": [3, "写真の上の文字 2 つと、ダイアログ"],
			"app/[locale]/contribution-tasks/dish-copy-survey.tsx": [2, "写真の上の文字"],
			"app/[locale]/contribution-tasks/dish-ranking-summary.tsx": [3, "一覧の上に重なるボタン 1 つと、ダイアログ 2 つ"],
			"components/EmptyState.tsx": [1, "地図の上に重ねる variant=overlay だけが使う"],
			"components/LocationAutocomplete.tsx": [1, "地図の上に重なる候補の一覧（overlay を指定した画面だけ）"],
			"components/VideoPlayer.tsx": [1, "動画の上の文字"],
			"features/dishCategories/components/DishCategoryCard.tsx": [2, "写真の上の文字"],
			"features/dishMedia/components/ActionButtons.tsx": [2, "写真・動画の上の白いアイコンと文字"],
			"features/dishMedia/components/DishMediaContent.tsx": [7, "写真・動画の上の文字"],
			"features/dishMedia/components/DishMediaMap.tsx": [2, "地図の上に重なる料理の写真と、そのつまみ"],
			"features/dishMedia/components/DishReviewsSection.tsx": [1, "写真・動画の上の文字（コメントの入口）"],
			"features/dishMedia/components/ExternalEmbedPlayer.tsx": [1, "動画の上の文字"],
			"features/dishMedia/components/ExternalEmbedPlayer.web.tsx": [1, "動画の上の文字"],
			"features/myDishes/components/MyDishesCalendarView.tsx": [1, "写真の上の日付"],
			"features/myDishes/components/MyDishesMapSheet.tsx": [1, "地図の下部に重なるシート"],
			"features/myDishes/components/MyDishesMapView.tsx": [1, "地図の上の現在地ボタン"],
			"features/onboarding/components/OnboardingStepView.tsx": [1, "写真の上の文字"],
			"features/profile/tabs/LikeTab.tsx": [1, "写真の上の文字"],
			"features/profile/tabs/save/SaveDishCategoryTab.tsx": [1, "写真の上の文字"],
			"features/restaurant/components/DishCardFeed.tsx": [1, "写真・動画の上の文字"],
			"features/restaurant/components/RestaurantDishes.tsx": [1, "写真の上の文字"],
			"features/tutorial/components/SpotlightTutorial.tsx": [1, "画面の上に重なる案内の吹き出し"],
		},
	},
	card: {
		label: "Card という名前の部品",
		pattern:
			/\b(?:function|const|class)\s+(?:[A-Z]\w*)?Card\b(?=\s*[<(=:{]|\s+extends)|\bimport\s*\{[^}]*\bCard\b[^}]*\}\s*from\s*["']react-native-paper["']/g,
		allow: {
			"components/ImageCardGrid.tsx": [1, "写真だけのタイル。影も枠も持たない"],
			"features/booking/components/Coupons.tsx": [1, "特典 1 件の行。影も枠も持たない"],
			"features/dishCategories/components/DishCategoryCard.tsx": [1, "料理の提案の主役の写真"],
			"features/dishCategories/components/DishCategoryVisualCard.tsx": [1, "料理の提案の主役の写真"],
			"features/dishCategoryGroupVotes/components/DishCategoryGroupVoteVoteCard.tsx": [1, "投票する料理の写真"],
			"features/myDishes/components/MyDishesListView.tsx": [2, "写真だけのタイル。影も枠も持たない"],
		},
	},
};

/** コメントを空白へ置き換える（行番号を保つ）。文字列の中の // は残す */
const stripComments = (source) =>
	source.replace(
		/("(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`)|\/\*[\s\S]*?\*\/|\/\/[^\n]*/g,
		(match, literal) => (literal ? literal : match.replace(/[^\n]/g, " ")),
	);

const hitsOf = (rule, source) => {
	const text = stripComments(source);
	return (rule.find ? rule.find(text) : [...text.matchAll(rule.pattern)]).map((match) => ({
		line: text.slice(0, match.index).split("\n").length,
		text: match[0].replace(/\s+/g, " ").trim(),
	}));
};

/** files は [相対パス, 中身][]。違反の文の配列を返す */
export const inspect = (files, rules = RULES) => {
	const errors = [];
	const seen = new Set(files.map(([file]) => file));
	for (const rule of Object.values(rules)) {
		for (const [file, [, reason]] of Object.entries(rule.allow)) {
			if (typeof reason !== "string" || reason.trim().length < 5)
				errors.push(`${file}: 許可の理由がありません（${rule.label}）`);
			if (!seen.has(file)) errors.push(`${file}: 許可リストにありますが、ファイルがありません（${rule.label}）`);
		}
		for (const [file, source] of files) {
			if (file === SOURCE_OF_TRUTH) continue;
			const hits = hitsOf(rule, source);
			const allowed = rule.allow[file]?.[0] ?? 0;
			if (hits.length > allowed) {
				errors.push(
					`${file}: ${rule.label}が ${hits.length} 件（許可は ${allowed} 件） ${hits.map((hit) => `L${hit.line} ${hit.text}`).join(" / ")}`,
				);
			} else if (hits.length < allowed) {
				errors.push(`${file}: ${rule.label}が ${hits.length} 件に減りました。許可リストの ${allowed} を直してください`);
			}
		}
	}
	return errors;
};

if (process.argv.includes("--selftest")) {
	const only = (allow = {}) =>
		Object.fromEntries(Object.entries(RULES).map(([key, rule]) => [key, { ...rule, allow }]));
	const cases = [
		["影の直書き", "shadowOpacity: 0.1,", 1],
		["Android の影", "elevation: 4,", 1],
		["部品へ渡す影", "<Surface elevation={2} />", 1],
		["CSS の影", 'boxShadow: "0 1px 2px red",', 1],
		["文字の影", "textShadowRadius: 2,", 1],
		["引用符付きのキー", '"shadowOpacity": 0.1,', 1],
		["引用符付きの elevation", "'elevation': 4,", 1],
		["省略記法", "const style = { elevation };", 1],
		["並びの中の省略記法", "const style = { flex: 1, shadowRadius, top: 0 };", 1],
		["filter の影", 'filter: [{ dropShadow: "0 1px 2px red" }],', 1],
		["CSS の box-shadow", 'const css = "a{box-shadow: 0 1px 2px red}";', 1],
		["CSS の drop-shadow", 'filter: "drop-shadow(0 1px 2px red)",', 1],
		["重なりの影の使用", "card: { ...overlayShadow },", 1],
		["写真の上の文字の影", "title: { ...mediaTextShadow },", 1],
		[
			"別名で読み込んだ影",
			'import { overlayShadow as floating } from "@/constants/Elevation";\ncard: { ...floating },',
			1,
		],
		["まとめて読み込んだ影", 'import * as E from "@/constants/Elevation";\ncard: { ...E.sheetShadow },', 1],
		["配列で渡す重なりの影", "style={[styles.a, sheetShadow]}", 1],
		["Card の定義", "export function SettingsCard() {}", 1],
		["memo した Card", "const Card = memo(Inner);", 1],
		["paper の Card", 'import { Card, Text } from "react-native-paper";', 1],
		["行のコメント", "// shadowOpacity: 0.1", 0],
		["塊のコメント", "/* elevation: 4 */", 0],
		["読み込みだけ", 'import { overlayShadow } from "@/constants/Elevation";', 0],
		["別名の読み込みだけ", 'import { overlayShadow as floating } from "@/constants/Elevation";', 0],
		["影と関係の無い別名", 'import { box as floating } from "./a";\ncard: { ...floating },', 0],
		["複数行の読み込み", 'import {\n\tmediaTextShadow,\n\toverlayShadow,\n} from "@/constants/Elevation";', 0],
		["Card を返す関数", "const renderCard = () => null;", 0],
		["Card を含むだけの名前", "const cardWidth = 1; function ImageCardGrid() {}", 0],
		["比較", "if (elevation === 2) {}", 0],
	];
	const failed = cases
		.filter(([, source, count]) => inspect([["a.tsx", source]], only()).length !== count)
		.map(([name]) => name);
	const ratchet = [
		["許可した件数", [["a.tsx", "elevation: 1,"]], { "a.tsx": [1, "試験のための理由"] }, 0],
		["許可より減った", [["a.tsx", ""]], { "a.tsx": [1, "試験のための理由"] }, 1],
		["許可より増えた", [["a.tsx", "elevation: 1, elevation: 2,"]], { "a.tsx": [1, "試験のための理由"] }, 1],
		["理由が無い", [["a.tsx", "elevation: 1,"]], { "a.tsx": [1, ""] }, 1],
		["ファイルが無い", [], { "a.tsx": [1, "試験のための理由"] }, 1],
	];
	for (const [name, files, allow, count] of ratchet)
		if (inspect(files, { rawShadow: { ...RULES.rawShadow, allow } }).length !== count) failed.push(name);
	if (failed.length > 0) {
		console.error("assert-flat-surfaces: 自己テストが失敗しました:", failed);
		process.exit(1);
	}
	console.log(`assert-flat-surfaces: 自己テスト ${cases.length + ratchet.length} 件 OK`);
	process.exit(0);
}

const walk = (dir) =>
	readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
		if (entry.isDirectory()) return SKIP_DIRS.has(entry.name) ? [] : walk(path.join(dir, entry.name));
		return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [path.join(dir, entry.name)] : [];
	});
const files = SCAN_DIRS.map((dir) => path.join(appRoot, dir))
	.filter((dir) => existsSync(dir))
	.flatMap(walk)
	.map((file) => [path.relative(appRoot, file).split(path.sep).join("/"), readFileSync(file, "utf8")]);
if (files.length < 100) {
	console.error(`assert-flat-surfaces: 走査できたファイルが ${files.length} 件だけです。走査先を確かめてください`);
	process.exit(1);
}
const errors = inspect(files);
if (errors.length > 0) {
	console.error(
		[
			`影または Card の部品が、許可リストと合いません（${errors.length} 件）。`,
			...errors.map((error) => `  - ${error}`),
			"",
			"内容を箱で囲まず、components/Section.tsx と 1px の罫線で区切ってください（docs/design-guidelines.md §3）。",
			"地図・写真・ほかの内容の上に重なる操作と、ダイアログ・案内の吹き出しだけは、constants/Elevation.ts の値を使い、理由を添えて許可リストへ足します。",
		].join("\n"),
	);
	process.exit(1);
}
console.log(`assert-flat-surfaces: OK（${files.length} ファイル）`);
