/**
 * #2197 メニュー表の写真から読み取った料理の検査。
 *
 * 【設計】
 * - 読み取りは «書いてある文字の書き写し» まで。価格の桁・税・重複は、読み取りの自己申告に頼らず
 *   同じメニューの中の値どうしで確かめる（自信ありげに 680 を 6800 と読むことがあるため）。
 * - 店舗に確認を求めるのは、ここで理由が付いた料理だけ。全件の見直しを求めると、確認されなくなる。
 * - アレルギーは読み取らない。追加した料理は必ず «未確認» から始まる。
 */
import { applyRate } from "./money";
import type { ServingSlot, TaxToday } from "./menu";

export const READING_PROBLEMS = ["not_menu", "unreadable", "cut_off"] as const;
export type ReadingProblem = (typeof READING_PROBLEMS)[number];

/** 写真 1 枚に書かれていた 1 品 */
export type ReadItem = {
	section: string | null;
	name: string;
	description: string | null;
	/** 書かれている価格。税抜と税込が並んでいれば税抜 */
	price: number | null;
	/** 税込の価格が別に並んでいるとき */
	priceWithTax: number | null;
	/** 昼と夜の価格が分かれているときの、昼の価格。price は夜の価格。税込の価格が書かれていれば税込 */
	lunchPrice: number | null;
	/** 昼だけ・夜だけの提供と書かれているとき。書かれていなければ空 */
	servingSlots: readonly ServingSlot[];
	/** «時価» «2名様から» */
	priceNote: string | null;
	isAlcohol: boolean;
	isNameUnsure: boolean;
	isPriceUnsure: boolean;
};
export type ReadPage = {
	/** 写真の中に «税込» «税抜» の表記があるとき。無ければ null */
	isTaxIncluded: boolean | null;
	problem: ReadingProblem | null;
	items: readonly ReadItem[];
};

export const ROW_ISSUES = [
	"name_unsure",
	"price_unsure",
	"price_missing",
	"price_digits",
	"tax_mismatch",
	"duplicate",
] as const;
export type RowIssue = (typeof ROW_ISSUES)[number];
/** 店舗が確認して修正する 1 行 */
export type ReadingRow = {
	id: string;
	/** 何枚目の写真か（0 から） */
	page: number;
	section: string | null;
	name: string;
	description: string | null;
	price: number | null;
	/** 昼の価格。null は price と同じ */
	lunchPrice: number | null;
	servingSlots: readonly ServingSlot[];
	priceNote: string | null;
	isAlcohol: boolean;
	isTaxIncluded: boolean;
	issues: readonly RowIssue[];
};

/** 同じ見出しの料理の中央の価格から、これ以上離れていたら桁の読み違いを疑う */
const FAR_IN_SECTION = 6;
/** 見出しの料理が少なく、メニュー全体と比べるとき。瓶や盛り合わせまで疑わない */
const FAR_IN_MENU = 12;
const ENOUGH = 4;

const median = (values: readonly number[]): number => {
	const sorted = [...values].sort((a, b) => a - b);
	return sorted[Math.floor(sorted.length / 2)];
};
const isFar = (price: number, middle: number, times: number) => price >= middle * times || price * times <= middle;
const duplicateKey = ({ name, price }: Pick<ReadingRow, "name" | "price">) =>
	`${name.normalize("NFKC").replace(/\s+/g, "").toLowerCase()}|${price}`;

/** 税抜と税込が並んでいるとき、税率と合うか。端数の丸め方は店舗ごとに違うので 1 円の差は許す */
function matchesTax(price: number, withTax: number, tax: TaxToday): boolean {
	return Object.values(tax).some((rate) => Math.abs(price + applyRate(price, rate) - withTax) <= 1);
}

export function toReadingRows(
	pages: readonly { page: number; reading: ReadPage }[],
	tax: TaxToday,
	newId: () => string,
	/** 先に読み取った料理。写真を後から追加したときも、重複と桁を全体で確かめる */
	known: readonly ReadingRow[] = [],
): ReadingRow[] {
	const rows = pages.flatMap(({ page, reading }) =>
		reading.items.map((item): ReadingRow => {
			const { price, priceWithTax } = item;
			// 昼の価格だけを持つ料理は登録できないため、価格の確認を求める
			const isLunchPriceAlone = price === null && priceWithTax === null && item.lunchPrice !== null;
			const issues: RowIssue[] = [];
			if (item.isNameUnsure) issues.push("name_unsure");
			if (item.isPriceUnsure || (isLunchPriceAlone && item.priceNote)) issues.push("price_unsure");
			if (price !== null && priceWithTax !== null && !matchesTax(price, priceWithTax, tax)) issues.push("tax_mismatch");
			if (price === null && priceWithTax === null && !item.priceNote) issues.push("price_missing");
			return {
				id: newId(),
				page,
				section: item.section,
				name: item.name,
				description: item.description,
				// お客様に表示する価格は税込のため、税込が書かれていればそちらを使う
				price: priceWithTax ?? price,
				lunchPrice: isLunchPriceAlone || item.lunchPrice === (priceWithTax ?? price) ? null : item.lunchPrice,
				servingSlots: item.servingSlots,
				priceNote: item.priceNote,
				isAlcohol: item.isAlcohol,
				isTaxIncluded: priceWithTax !== null || (reading.isTaxIncluded ?? true),
				issues,
			};
		}),
	);
	const doubted = new Set(findOddPrices([...known, ...rows]));
	const seen = new Set(known.map(duplicateKey));
	return rows.map((row) => {
		const issues = [...row.issues];
		if (doubted.has(row.id) && !issues.includes("price_unsure")) issues.push("price_digits");
		const key = duplicateKey(row);
		if (seen.has(key)) issues.push("duplicate");
		seen.add(key);
		return { ...row, issues };
	});
}

/** 桁を読み違えた疑いのある料理の ID */
export function findOddPrices(rows: readonly Pick<ReadingRow, "id" | "section" | "price">[]): string[] {
	const priced = rows.filter((row): row is typeof row & { price: number } => row.price !== null && row.price > 0);
	const bySection = new Map<string | null, (typeof priced)[number][]>();
	for (const row of priced) bySection.set(row.section, [...(bySection.get(row.section) ?? []), row]);
	const all = priced.map((row) => row.price);
	// 1 円単位の価格がほとんど無いメニューの中の «581» は、«580» の読み違いを疑う
	const isRound = priced.length >= ENOUGH && all.filter((price) => price % 10 === 0).length >= all.length * 0.8;
	return priced
		.filter((row) => {
			if (isRound && row.price % 10 !== 0) return true;
			const near = (bySection.get(row.section) ?? []).map((other) => other.price);
			if (near.length >= ENOUGH) return isFar(row.price, median(near), FAR_IN_SECTION);
			return all.length >= ENOUGH && isFar(row.price, median(all), FAR_IN_MENU);
		})
		.map((row) => row.id);
}
