/**
 * #2194 メニューの表を読む。店の表計算の «見た目のための» 書き方（区分のセルの結合・■前菜 の行）も読む。
 *
 * 【設計】
 * - **アレルギーは、こちらの書き出しにある «アレルギーの確認» の列が埋まっているときだけ確定にする。**
 *   ほかの表の言葉は候補（allergenCandidates）に置き、店が 1 品ずつ確かめるまで客に見せない。
 * - 税込 / 税抜がどこにも書いていなければ `priceIncludesTax` を null で返す。店にファイル全体で 1 回だけ聞く。
 */
import { parseFlag, parseList, parsePrice, readTaxMark, type TaxMark } from "./amounts";
import { ALLERGEN_WORDS, parseAllergens, type AllergenWord } from "./allergens";
import type { ColumnMap } from "./columns";
import { convertRows, type RowEdits, type RowReader } from "./convert";
import type { ImportRow } from "./notes";
import type { ImportTable } from "./read";
import { collapseSpaces, foldWidth, nameKey, nfkc, shortHash, splitItems } from "./text";

export type AllergenStatus = "unchecked" | "none" | "listed";

/** `restaurant_menu_items`（と、その区分・メニューの名前）に入れる値 */
export type ImportedMenuItem = {
	/** 書き出しに付けた品の番号。あれば名前を直しても同じ品だと分かる */
	itemId: string | null;
	menuName: string | null;
	sectionName: string | null;
	name: string;
	nameEn: string | null;
	description: string | null;
	descriptionEn: string | null;
	priceAmount: number | null;
	takeoutPriceAmount: number | null;
	deliveryPriceAmount: number | null;
	/** null は «ファイルに書いていない»。店が選んだ値（options.priceIncludesTax）で埋まる */
	priceIncludesTax: boolean | null;
	priceNote: string | null;
	isAlcohol: boolean;
	allergenStatus: AllergenStatus;
	allergens: readonly string[];
	mayContain: readonly string[];
	/** 表に書いてあったが、店が確かめていないもの。確かめるまで allergens へ入れない */
	allergenCandidates: readonly string[];
	labels: readonly string[];
	isSignature: boolean;
	isHidden: boolean;
	/** 大きさ。priceDelta は品の値段（priceAmount）との差。小盛りは負 */
	sizes: readonly { name: string; priceDelta: number }[];
	sortOrder: number;
};

export type MenuConvertOptions = {
	/** 表に税の書き方が無いときに使う、店の答え */
	priceIncludesTax?: boolean | null;
	/** 表にメニューの名前が無いときに入れる名前 */
	defaultMenuName?: string | null;
	allergens?: readonly AllergenWord[];
	edits?: RowEdits;
};

const ALCOHOL = new RegExp(
	"焼酎|ビール|ビア|ラガー|ペールエール|ipa(?![a-z])|ワイン|サワー|ハイボール|カクテル|ウ[イィ]スキー|バーボン|スコッチ|ブランデー|リキュール|" +
		"スパークリング|シャンパン|シャンパーニュ|プロセッコ|サングリア|シードル|泡盛|どぶろく|ホッピー|マッコリ|アルコール|酒類|" +
		// «紹興酒» «果実酒» «地酒»。«酒» で終わるもの
		"酒(?:$|[\\s(（・/])|純米|吟醸|本醸造|熱燗|冷酒|にごり酒|" +
		// «ウーロンハイ» «緑茶ハイ» «緑茶割り»
		"[^\\s]ハイ(?:$|[\\s(（・/])|(?:水|湯|茶|ソーダ|炭酸|ウーロン|コーラ|ジュース|牛乳)割り?(?!引)|" +
		"ジン(?:トニック|ライム|バック|フィズ|リッキー|ソーダ)|トニック|モスコミュール|モヒート|カシス(?:オレンジ|ソーダ|ウーロン|グレープ|ミルク|ビア)|" +
		"ファジーネーブル|テキーラ|ウ[オォ]ッカ|ラム(?:コーク|ソーダ|酒)|マティーニ|マルガリータ|スプリッツァー|ミモザ|キール(?:$|ロワイヤル)|" +
		"生中|中生|中ジョッキ",
	"i",
);
/** 酒を使った料理と、酒でない飲み物 */
const NOT_ALCOHOL =
	/ノンアル|ソフトドリンク|アルコール(?:なし|フリー|以外|0)|甘酒|料理酒|風味|煮|衣|漬|蒸|焼き|ソース|ゼリー|アイス(?!ワイン)|ケーキ|トニックウォーター$/;
/** 飲み物の区分。ここにある «決められない品» は、酒ではないと決め付けずに聞く */
const DRINK_SECTION = /ドリンク|飲み?物|飲料|お?酒|アルコール|ボトル|drink|beverage/i;
const SOFT_DRINK =
	/ソフト|ノンアル|ジュース|茶|ティー|コーヒー|珈琲|カフェ|ラテ|エスプレッソ|コーラ|ジンジャーエール|サイダー|ラムネ|ソーダ|水|ウォーター|ミルク|牛乳|カルピス|レモネード|レモンスカッシュ|スカッシュ|ココア|甘酒|スムージー|tea|coffee|juice|water/i;

/**
 * «区分に入っていない» «メニューに分けていない» の書き方。空にすると «上のセルと同じ» と読まれ、
 * 書き出したファイルを戻したときに、直前の品の区分へ入ってしまう
 */
export const NO_SECTION = "（区分なし）";
export const NO_MENU = "（メニューなし）";
const isNoGroup = (text: string) => /^[(（]?(?:区分|カテゴリー?|メニュー)?(?:なし|無し)[)）]?$/.test(text);
/** 区分の見出しとして書かれた行。名前だけがあり、飾りの記号が付いている */
const HEADING = /^(?:[■◆●▼★◇□○▶【《〈<≪]+)\s*(.+?)\s*[】》〉>≫■◆●★◇□]*$/;

const STATUS_WORDS: readonly [RegExp, AllergenStatus][] = [
	[/^(?:未確認|確認していない|unchecked)$/i, "unchecked"],
	[/^(?:使っていない|使用なし|なし|無し|none)$/i, "none"],
	[/^(?:使っている|あり|有り|確認済み?|listed)$/i, "listed"],
];

export function convertMenus(
	table: ImportTable,
	map: ColumnMap,
	options: MenuConvertOptions = {},
): readonly ImportRow<ImportedMenuItem>[] {
	const dictionary = options.allergens ?? ALLERGEN_WORDS;
	const headerOf = (field: string) => map.columns.find((column) => column.field === field)?.header ?? "";
	const headerTax: TaxMark = readTaxMark(headerOf("price"));
	const hasPrice = map.columns.some(({ field }) => field === "price");
	// 持ち帰りの値段だけの表。いまの店内の値段と扱いが同じかは、planMenus が見る
	const otherTax: TaxMark = hasPrice
		? null
		: (readTaxMark(headerOf("takeout_price")) ?? readTaxMark(headerOf("delivery_price")));
	const hasSectionColumn = map.columns.some(({ field }) => field === "section");
	let section: string | null = null;
	let menu: string | null = null;
	let isMenuFree = false;
	let sortOrder = 0;

	return convertRows<ImportedMenuItem>(table, map, options.edits, (reader) => {
		const rawName = collapseSpaces(foldWidth(reader.get("name")));
		const rawSection = collapseSpaces(foldWidth(reader.get("section")));
		const rawMenu = collapseSpaces(foldWidth(reader.get("menu")));
		const rawPrice = reader.get("price");

		const isBare = ["price", "description", "takeout_price", "tax"].every((field) => reader.get(field) === "");
		// 区分の欄だけの行は飾りが無くても見出し。品名の欄にある見出しは、飾りの記号で見分ける
		const headingText = rawName === "" ? rawSection : HEADING.test(rawName) ? rawName : "";
		if (isBare && headingText !== "") {
			section = HEADING.exec(headingText)?.[1] ?? headingText;
			return { key: `row:${reader.rowNo}`, record: null, isHeading: true };
		}
		if (rawMenu) {
			isMenuFree = isNoGroup(rawMenu);
			const next = isMenuFree ? null : rawMenu;
			if (next !== menu) section = null;
			menu = next;
		}
		if (rawSection) section = isNoGroup(rawSection) ? null : rawSection;
		// 表計算の «セルの結合» は、2 行目から空になって書き出される
		else if (section !== null && hasSectionColumn) reader.note("fixed", "section", "section_carried", "", section);
		if (rawName === "") {
			reader.note("blocked", "name", "required_missing", "");
			return { key: `row:${reader.rowNo}`, record: null };
		}

		const price = parsePrice(rawPrice);
		if (price.issue) {
			const level = price.issue === "price_on_request" ? "fixed" : "check";
			reader.note(
				level,
				"price",
				price.issue,
				rawPrice,
				price.note ?? (price.amount === null ? null : String(price.amount)),
			);
		} else if (price.amount === null && reader.get("price_note") === "")
			reader.note("check", "price", "price_missing", rawPrice);
		const tax = readTaxCell(reader.get("tax"), headerOf("tax")) ?? price.tax ?? headerTax ?? otherTax;
		const priceIncludesTax = tax === null ? (options.priceIncludesTax ?? null) : tax === "included";
		/** 税込 / 税抜の印は、品に 1 つしか持てない。店内と違う扱いで書いてある値段は、そのまま入れると税のぶん安くなる */
		const isTaxDifferent = (field: string, mark: TaxMark): boolean => {
			const own = mark ?? readTaxMark(headerOf(field));
			// 店内の値段がどちらか分からない間は、比べようがないので入れない（店の答えを受けて読み直す）
			const isDifferent =
				own !== null && (priceIncludesTax === null ? hasPrice : (own === "included") !== priceIncludesTax);
			if (isDifferent) reader.note("check", field, "price_tax_differs", reader.get(field));
			return isDifferent;
		};
		const other = (field: string): number | null => {
			const raw = reader.get(field);
			const parsed = parsePrice(raw);
			if (parsed.issue)
				reader.note("check", field, parsed.issue, raw, parsed.amount === null ? null : String(parsed.amount));
			return parsed.amount === null || isTaxDifferent(field, parsed.tax) ? null : parsed.amount;
		};
		const flag = (field: string): boolean | null => {
			const parsed = parseFlag(reader.get(field));
			if (parsed.issue) reader.note("check", field, parsed.issue, reader.get(field));
			return parsed.value;
		};
		const name = reader.cut("name", rawName, 100);
		const sectionName = section === null ? null : reader.cut("section", section, 100);
		const menuName = menu ?? (isMenuFree ? null : (options.defaultMenuName ?? null));
		const itemId = nfkc(reader.get("item_id")).trim() || null;
		const rawNote = reader.get("price_note");
		sortOrder += 1;

		const text = (field: string, max: number) => (reader.get(field) ? reader.cut(field, reader.get(field), max) : null);
		return {
			key: itemId ? `id:${itemId}` : menuItemKey(menuName, sectionName, name),
			record: {
				itemId,
				menuName: menuName === null ? null : reader.cut("menu", menuName, 100),
				sectionName,
				name,
				nameEn: text("name_en", 100),
				description: text("description", 1000),
				descriptionEn: text("description_en", 1000),
				priceAmount: price.amount,
				takeoutPriceAmount: other("takeout_price"),
				deliveryPriceAmount: other("delivery_price"),
				priceIncludesTax,
				priceNote: rawNote ? reader.cut("price_note", rawNote, 50) : price.note,
				isAlcohol: readAlcohol(reader, sectionName, name),
				...readAllergenColumns(reader, dictionary),
				labels: parseList(reader.get("labels"), 20).map((label) => reader.cut("labels", label, 50)),
				isSignature: flag("is_signature") ?? false,
				isHidden: flag("is_hidden") ?? flag("is_visible") === false,
				sizes: (price.sizes.length > 0 ? price.sizes : readSizes(reader, isTaxDifferent)).map((size) => ({
					name: reader.cut("sizes", size.name, 50),
					priceDelta: size.amount - (price.amount ?? 0),
				})),
				sortOrder,
			},
		};
	});
}

/** 品の番号が無い表で、同じ品だと分かるための鍵 */
export const menuItemKey = (menu: string | null, section: string | null, name: string) =>
	`item:${shortHash([menu, section, name].map(nameKey).join("|"))}`;

/** «税込» の列に ○ と × を付ける書き方もある */
function readTaxCell(raw: string, header: string): TaxMark {
	const isMarked = parseFlag(raw).value;
	const column = readTaxMark(header);
	if (isMarked === null || column === null) return readTaxMark(raw);
	return isMarked === (column === "included") ? "included" : "excluded";
}

/** 書き出しの «並 800円 / 大 1000円»。大きさが 1 つだけの品もある */
function readSizes(
	reader: RowReader,
	isTaxDifferent: (field: string, mark: TaxMark) => boolean,
): readonly { name: string; amount: number }[] {
	const raw = reader.get("sizes");
	const parts = splitItems(raw, /[/／、\n]/);
	if (parts.length === 0 || isTaxDifferent("sizes", readTaxMark(raw))) return [];
	const sizes = parts.flatMap(({ text }) => {
		const matched = /^(.+?)\s*[:：]?\s*([¥￥\\]?\s*[\d０-９][\d０-９,，.．万千百]*\s*円?)$/.exec(text);
		const amount = matched ? parsePrice(matched[2]).amount : null;
		return matched && amount !== null ? [{ name: matched[1], amount }] : [];
	});
	// 1 つでも読めない大きさがあれば知らせる。黙って落とすと、大盛りだけが消える
	if (sizes.length < parts.length) reader.note("check", "sizes", "price_invalid", raw);
	return sizes;
}

/** 持ち帰りの税率が変わるので、酒かどうかは要る。列が無ければ区分と名前から当て、印を付ける */
function readAlcohol(reader: RowReader, section: string | null, name: string): boolean {
	const raw = nfkc(reader.get("is_alcohol")).trim();
	const parsed = parseFlag(raw);
	if (parsed.value !== null) return parsed.value;
	if (/^(?:お?酒類?|アルコール(?:飲料|類)?|alcohol)$/i.test(raw)) return true;
	if (/ソフト|ノンアル|以外|酒でない|酒ではない/.test(raw)) return false;
	if (parsed.issue) reader.note("check", "is_alcohol", parsed.issue, raw);
	const target = `${section ?? ""} ${name}`.trim();
	const isLikely = (ALCOHOL.test(section ?? "") || ALCOHOL.test(name)) && !NOT_ALCOHOL.test(target);
	if (isLikely) reader.note("check", "is_alcohol", "alcohol_guessed", target, "酒");
	else if (DRINK_SECTION.test(section ?? "") && !SOFT_DRINK.test(target))
		reader.note("check", "is_alcohol", "alcohol_unclear", target, "酒ではない");
	return isLikely;
}

function readAllergenColumns(
	reader: RowReader,
	dictionary: readonly AllergenWord[],
): Pick<ImportedMenuItem, "allergenStatus" | "allergens" | "mayContain" | "allergenCandidates"> {
	const contains = parseAllergens(reader.get("allergens"), dictionary);
	const may = parseAllergens(reader.get("may_contain"), dictionary);
	const unknown = [...contains.unknown, ...may.unknown];
	if (unknown.length > 0) reader.note("check", "allergens", "allergen_unknown", unknown.join("、"));

	const rawStatus = nfkc(reader.get("allergen_status")).trim();
	const claimed = STATUS_WORDS.find(([pattern]) => pattern.test(rawStatus))?.[1] ?? "unchecked";
	const hasAny = contains.codes.length + may.codes.length > 0;
	// 知らない言葉が混じる・確認の列と中身が食い違うなら、確定にしない
	const isConsistent = unknown.length === 0 && (claimed === "listed") === hasAny;
	if (claimed !== "unchecked" && isConsistent)
		return { allergenStatus: claimed, allergens: contains.codes, mayContain: may.codes, allergenCandidates: [] };
	if (hasAny || contains.isNone || claimed !== "unchecked")
		reader.note("check", "allergens", "allergen_needs_confirm", reader.get("allergens"));
	return {
		allergenStatus: "unchecked",
		allergens: [],
		mayContain: [],
		allergenCandidates: [...new Set([...contains.codes, ...may.codes])],
	};
}
