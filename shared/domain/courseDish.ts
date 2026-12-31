/**
 * #2377 コースに、選んだ料理が書かれているか。
 *
 * 【設計】
 * - コースと料理を結ぶ表は持たない。常に、今のコースの名前と説明文だけで判定する（店舗の入力は 0 回）。
 *   お客様の予約の画面と、店舗のコースの編集画面は、必ずこの部品を使う。
 * - 料理の表記は、料理カテゴリーの名前と、表記の違いの表から渡す。加えて、自店の公開中の品目名も使う。
 *   品目名だけで一致した場合は、その品目名を返す（見出しを「焼き鳥の記載がある」としないため）。
 * - 迷う場合は「書かれていない」とする。一致しないコースも「そのほかのコース」として必ず表示するため、
 *   見落としても予約はできる。出さない意味の語（EXCLUDED）は、ここだけで管理する。
 */
import type { CourseProblem } from "./availability";

/** 料理カテゴリーの表記 1 つ。parentIds は上位のカテゴリー（味噌ラーメン → ラーメン） */
export type DishTerm = { categoryId: string; parentIds: readonly string[]; surface: string };
/** 自店の公開中の品目 */
export type DishItem = { categoryId: string; parentIds: readonly string[]; name: string };
export type DishDictionary = {
	/** 文章に含まれる表記。別の料理の名前を見分けるため、選んだ料理以外の表記も渡す */
	terms: readonly DishTerm[];
	items: readonly DishItem[];
	storeName: string;
};
export type DishMention = {
	/** 料理が書かれている文章。店舗が書いたまま */
	excerpt: string;
	/** 品目名だけで一致したときの品目名 */
	itemName: string | null;
};
export type CourseText = { name: string; description: string | null };

/** 全角・半角と大文字・小文字をそろえる。空白は 1 つにまとめて残す（「ラーメン サラダ」を「ラーメンサラダ」としないため） */
export const plainWords = (text: string): string => text.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
const plain = (text: string) => plainWords(text).replace(/ /g, "");

const KATAKANA = /[ァ-ヶー]/;
const HIRAGANA = /[ぁ-ゖー]/;
/** 料理ではなく、出し方を表す語。「焼き鳥定食」は焼き鳥とする */
const SERVING_WORDS = /^(定食|セット|コース|盛り合わせ|盛合せ|弁当|御膳|膳|食べ放題|飲み放題)$/;
/** 語の直後にあると、出さない意味になる語。「骨なし唐揚げ」「おもてなし」を除かないため、直後だけを見る */
const EXCLUDED_NEXT = [
	/^(コース)?(なし|無し|ぬき|抜)/,
	/^(\([^)]*\))?(の代わり|のかわり|に代えて|に替えて)/,
	/^\(\+[0-9]/,
];
/** 語の後ろにあると、出さない・別料金の意味になる語 */
const EXCLUDED_AFTER =
	/(付きません|つきません|付かない|含みません|含まれません|含まれていません|含まない|ございません|ありません|(提供|用意|お出し)(は|が)?(でき|いたし|致し|して(おり|い)|し)(ません|ておりません)|提供しない|(の|が|は)ない|除く|除いた|除き|以外|不可|別料金|別途|追加でき|オプション)/;
/** 語の前にあると、別料金の意味になる語 */
const EXCLUDED_BEFORE = /(別料金|別途|追加で|オプション|\+[0-9,]+円)/;

/** 語の境界か。英字と、かな 2 文字以内の語・漢字 1 文字は、同じ種類の文字の並びの途中では一致させない */
function isWholeWord(word: string, before: string, after: string): boolean {
	const previous = before.slice(-1);
	const next = after.slice(0, 1);
	if (/^[a-z]/.test(word)) return !/[a-z]/.test(previous) && !/[a-z]/.test(next);
	if (/^[ァ-ヶー]{1,2}$/.test(word)) return word.length > 1 && !KATAKANA.test(previous) && !KATAKANA.test(next);
	if (/^[ぁ-ゖー]{1,2}$/.test(word)) {
		// ひらがなは、前後の助詞だけを許す
		const isJoinedBefore = HIRAGANA.test(previous) && !/[のとやもり]/.test(previous);
		const isJoinedAfter = HIRAGANA.test(next) && !/[とやもを]/.test(next);
		return word.length > 1 && !isJoinedBefore && !isJoinedAfter;
	}
	if (/^[一-龠]$/.test(word)) {
		const isJoinedAfter = /[一-龠々]/.test(next) || (/[ぁ-ゖ]/.test(next) && !/[とやのはをも]/.test(next));
		return !isJoinedAfter && !(before + word).endsWith("土鍋");
	}
	return true;
}

/** 別の料理の名前の一部か（ラーメンサラダはサラダ、鍋焼きうどんはうどん） */
const isPartOfOther = (
	text: string,
	{ at, end, word }: { at: number; end: number; word: string },
	others: readonly string[],
): boolean => {
	return others.some((other) => {
		if (text.startsWith(other, end) && !SERVING_WORDS.test(other)) {
			const following = text.slice(end + other.length, end + other.length + 1);
			if (other.length >= 3 || /[一-龠]/.test(other) || !/[ぁ-ゖァ-ヶー]/.test(following)) return true;
		}
		const offset = other.indexOf(word);
		return offset >= 0 && other.length > offset + word.length && at >= offset && text.startsWith(other, at - offset);
	});
};

/** 語を含む、同じ料理の長い表記の終わり。「唐揚」で一致した「唐揚げ抜き」では、「唐揚げ」の後ろを調べる */
const endOfDish = (text: string, at: number, word: string, own: readonly string[]): number =>
	Math.max(
		at + word.length,
		...own.map((longer) => {
			const offset = longer.indexOf(word);
			return offset >= 0 && at >= offset && text.startsWith(longer, at - offset) ? at - offset + longer.length : 0;
		}),
	);

/** 語の後ろのうち、その語にかかる範囲。次のかっこ・「※」より後ろは、ほかの項目についての記載とみなす */
const scopeAfter = (after: string) => /^(?:\([^)]*\))?[^(※]*/.exec(after.replace(/ /g, ""))![0];

/** 文章に、語が「その料理を出す」意味で書かれているか。own は同じ料理の表記、others は別の料理の表記。すべて plainWords の形で渡す */
function hasWord(text: string, word: string, own: readonly string[], others: readonly string[]): boolean {
	if (word === "") return false;
	for (let at = text.indexOf(word); at >= 0; at = text.indexOf(word, at + 1)) {
		const before = text.slice(0, at);
		if (!isWholeWord(word, before, text.slice(at + word.length))) continue;
		const end = endOfDish(text, at, word, own);
		if (isPartOfOther(text, { at, end, word }, others)) continue;
		const scope = scopeAfter(text.slice(end));
		if (EXCLUDED_NEXT.some((pattern) => pattern.test(scope)) || EXCLUDED_AFTER.test(scope)) continue;
		if (EXCLUDED_BEFORE.test(before.replace(/ /g, "").replace(/\([^)]*\)/g, ""))) continue;
		return true;
	}
	return false;
}

/** 店舗の名前は、料理の記載とみなさない（「焼き鳥太郎の海鮮コース」）。ただし、料理名の一部でもある名前（「鳥」）は除かない */
const removableName = ({ storeName, terms }: DishDictionary): string => {
	const name = plain(storeName);
	return name === "" || terms.some(({ surface }) => plain(surface).includes(name)) ? "" : storeName;
};
/** 読点・句点・行で区切る。桁の「,」では区切らない。行の「#」より後は、検索用の語のため使わない */
const segmentsOf = (text: string, storeName: string): string[] =>
	(storeName === "" ? text : text.split(storeName).join(""))
		.split("\n")
		.flatMap((line) => line.replace(/[#＃].*$/, "").split(/[、。]|[,，](?![0-9０-９]{3})/))
		.map((segment) => segment.trim())
		.filter((segment) => segment !== "");

/** 料理が書かれている最初の文章。料理名を、品目名より優先する。書かれていなければ null */
export type FindDish = (text: string | null, categoryId: string) => DishMention | null;
export function dishFinder(dictionary: DishDictionary): FindDish {
	const storeName = removableName(dictionary);
	const terms = dictionary.terms.map((term) => ({ ...term, word: plainWords(term.surface) }));
	const items = dictionary.items
		.map((item) => ({ ...item, word: plainWords(item.name) }))
		// 1 文字の品目名（「皮」など）は、ほかの語と区別できない
		.filter(({ word }) => word.length >= 2)
		.sort((a, b) => (a.name < b.name ? -1 : 1));
	return (text, categoryId) => {
		if (!text) return null;
		// 下位のカテゴリーを含む（ラーメンを選んだお客様には、味噌ラーメンのコースも該当する）
		const isInside = (row: { categoryId: string; parentIds: readonly string[] }) =>
			row.categoryId === categoryId || row.parentIds.includes(categoryId);
		const own = terms.filter(isInside).map(({ word }) => word);
		const others = terms.filter((term) => !isInside(term) && term.word !== "").map(({ word }) => word);
		const segments = segmentsOf(text, storeName).map((excerpt) => ({ excerpt, plain: plainWords(excerpt) }));
		const byDish = segments.find((segment) => own.some((word) => hasWord(segment.plain, word, own, others)));
		if (byDish) return { excerpt: byDish.excerpt, itemName: null };
		for (const segment of segments) {
			const item = items.find((row) => isInside(row) && hasWord(segment.plain, row.word, own, others));
			if (item) return { excerpt: segment.excerpt, itemName: item.name };
		}
		return null;
	};
}

/** コースの名前と説明文での判定。文章は説明文を優先し（「焼き鳥5本」と本数まで伝わるため）、無ければ名前を示す */
export function findDishInCourse(
	find: FindDish,
	course: CourseText,
	categoryId: string,
): (DishMention & { isInName: boolean }) | null {
	const name = find(course.name, categoryId);
	const description = find(course.description, categoryId);
	const shown = description ?? name;
	if (!shown) return null;
	const isByDish = [name, description].some((mention) => mention !== null && mention.itemName === null);
	return { excerpt: shown.excerpt, itemName: isByDish ? null : shown.itemName, isInName: name !== null };
}

/** そのコースが先に表示される料理カテゴリー。店舗のコースの編集画面に、結果だけを示すために使う */
export function dishesInCourse(find: FindDish, { terms, items }: DishDictionary, course: CourseText): string[] {
	const text = plainWords(`${course.name}\n${course.description ?? ""}`);
	const mentioned = [
		...terms.filter(({ surface }) => text.includes(plainWords(surface))),
		...items.filter(({ name }) => text.includes(plainWords(name))),
	];
	const candidates = new Set(mentioned.flatMap(({ categoryId, parentIds }) => [categoryId, ...parentIds]));
	return [...candidates].filter((categoryId) => findDishInCourse(find, course, categoryId) !== null);
}

/**
 * コースの一覧の区分。
 * dish: 選んだ料理の記載がある / menu_item: 店舗の品目名の記載がある / other: そのほか /
 * all: 記載のあるコースが 1 件も無い、または料理を選んでいない（「焼き鳥のコースはありません」とは書かない）
 */
export type CourseGroupKind = "dish" | "menu_item" | "other" | "all";
export type CourseChoice<C> = {
	course: C;
	mention: ReturnType<typeof findDishInCourse>;
	problem: CourseProblem | null;
};
export type CourseGroup<C> = {
	kind: CourseGroupKind;
	/** menu_item のときの品目名 */
	itemName: string | null;
	choices: readonly CourseChoice<C>[];
};

/** 選んだ料理の記載があるコースを先に、ほかの全件を続けて並べる。選べないコースも隠さず、区分の最後に置く。渡す順は店舗の順 */
export function groupCourses<C>(choices: readonly CourseChoice<C>[]): CourseGroup<C>[] {
	const selectableFirst = (rows: readonly CourseChoice<C>[]) =>
		[...rows].sort(
			(a, b) =>
				Number(a.problem !== null) - Number(b.problem !== null) ||
				// 名前に料理が書かれているコースを先にする
				Number(b.mention?.isInName ?? false) - Number(a.mention?.isInName ?? false),
		);
	const group = (kind: CourseGroupKind, rows: readonly CourseChoice<C>[], itemName: string | null = null) =>
		rows.length > 0 ? [{ kind, itemName, choices: selectableFirst(rows) }] : [];
	const byDish = choices.filter(({ mention }) => mention?.itemName === null);
	const itemNames = [...new Set(choices.flatMap(({ mention }) => mention?.itemName ?? []))].sort();
	const rest = choices.filter(({ mention }) => mention === null);
	return [
		...group("dish", byDish),
		...itemNames.flatMap((name) =>
			group(
				"menu_item",
				choices.filter(({ mention }) => mention?.itemName === name),
				name,
			),
		),
		...group(rest.length === choices.length ? "all" : "other", rest),
	];
}
