import type { TaxToday } from "@shared/domain/menu";
import { describe, expect, it } from "vitest";
import { NO_EXTRA } from "./draft";
import { kindOf, problemOf } from "./files";
import { openPastedTable, openTable, rowsOfTable, rowsOfText, type RowsContext } from "./sources";

const tax: TaxToday = { standard: 1000, food: 800 };
const context: RowsContext = { page: 0, tax, known: [] };
const read = (text: string, part: Partial<RowsContext> = {}) => {
	const opened = openTable(text);
	if (!opened.ok) throw new Error(opened.reason);
	return rowsOfTable(opened.opened.table, opened.opened.columns, { ...context, ...part });
};

describe("貼り付けた文章", () => {
	it("見出しと料理に分け、価格のない料理は確認を求める", () => {
		const rows = rowsOfText("【焼き物】\n鶏もも炭火焼き 880\n厚切りベーコン 780円\n本日の一品", context);
		expect(rows.map(({ section, name, price }) => [section, name, price])).toEqual([
			["焼き物", "鶏もも炭火焼き", 880],
			["焼き物", "厚切りベーコン", 780],
			["焼き物", "本日の一品", null],
		]);
		expect(rows.map(({ issues }) => issues)).toEqual([[], [], ["price_missing"]]);
	});
	it("登録済みの料理・ほかの行との重複は、読み取りの確認の理由に含めない（plan.ts が判定する）", () => {
		const known = rowsOfText("鶏もも炭火焼き 880", context);
		expect(rowsOfText("鶏もも 炭火焼き 880\n鶏もも炭火焼き 980", { ...context, page: 1, known })).toMatchObject([
			{ page: 1, issues: [] },
			{ page: 1, issues: [] },
		]);
	});
});

describe("表のファイルと貼り付けた表", () => {
	it("見出し・時間帯・税・サイズ・英語名を読み取る", () => {
		const { rows, needsTaxAnswer } = read(
			"見出し,料理名,価格（税抜）,提供の時間帯,英語名\n定食,唐揚げ定食,900,ランチ,Fried chicken set\n,焼き魚定食,並 950円 / 大 1100円,,",
		);
		expect(needsTaxAnswer).toBe(false);
		expect(rows[0]).toMatchObject({
			section: "定食",
			name: "唐揚げ定食",
			price: 900,
			isTaxIncluded: false,
			servingSlots: ["lunch"],
			extra: { nameEn: "Fried chicken set" },
			isTaxStated: true,
		});
		expect(rows[1]).toMatchObject({ section: "定食", name: "焼き魚定食", isTaxIncluded: false });
	});
	it("税の記載がない表は税込として読み取り、確認が必要なことを返す", () => {
		const { rows, needsTaxAnswer } = read("料理名,価格\n枝豆,380");
		expect(rows[0]).toMatchObject({ isTaxIncluded: true, isTaxStated: false });
		expect(needsTaxAnswer).toBe(true);
	});
	it("酒類の推定は、確認が必要な注意として残す。アレルギーの記載は料理に設定しない", () => {
		const { rows } = read("見出し,料理名,価格,アレルギー\nドリンク,ハイボール,480,小麦");
		expect(rows[0].notes.map(({ code }) => code)).toEqual(["alcohol_guessed"]);
		expect(rows[0].extra).toEqual(NO_EXTRA);
		expect(rows[0].fields).not.toContain("is_alcohol");
	});
	it("表にある列と、読み取れなかった欄を区別する。出力した表の番号は、登録済みの料理との照合に使う", () => {
		const { rows } = read("商品番号,料理名,価格,持ち帰り価格\na1,枝豆,ABC,380");
		expect(rows[0].fields).toEqual(["item_id", "name", "price", "takeout_price"]);
		expect(rows[0]).toMatchObject({ price: null, unread: ["price"], extra: { itemId: "a1", takeoutPriceAmount: 380 } });
	});
	it("料理名のない行は登録せず、件数を返す", () => {
		const { rows, skipped } = read("料理名,価格,説明\n枝豆,380,塩ゆで\n,480,説明だけの行");
		expect(rows.map(({ name }) => name)).toEqual(["枝豆"]);
		expect(skipped).toBe(1);
	});
	it("料理名の列を外すと、登録できない理由を返す", () => {
		const opened = openTable("料理名,価格\n枝豆,380");
		if (!opened.ok) throw new Error(opened.reason);
		const columns = opened.opened.columns.map((column) => ({ ...column, field: null }));
		expect(rowsOfTable(opened.opened.table, columns, context)).toMatchObject({ isNameMissing: true, rows: [] });
	});
	it("表計算ソフトのセルの貼り付けは表として、タブのない文章は 1 行 1 品として読む", () => {
		expect(openPastedTable("料理名\t価格\n枝豆\t380")?.columns.map(({ field }) => field)).toEqual(["name", "price"]);
		expect(openPastedTable("枝豆 380\n焼き鳥 190")).toBeNull();
	});
});

describe("選択したファイルの判定", () => {
	it("端末によって種類が空になるファイルは、拡張子で判定する", () => {
		expect(kindOf({ name: "IMG_1.HEIC", type: "" })).toBe("photo");
		expect(kindOf({ name: "menu.pdf", type: "" })).toBe("pdf");
		expect(kindOf({ name: "menu.XLSX", type: "" })).toBe("workbook");
		expect(kindOf({ name: "menu.csv", type: "application/vnd.ms-excel" })).toBe("table");
		expect(kindOf({ name: "menu.docx", type: "" })).toBeNull();
	});
	it("対応していない形式・空・大きすぎるファイルの理由を返す", () => {
		// 端末が渡す File そのもので確かめる（name・type は展開すると失われる）
		const file = (name: string, type: string, size = 1) =>
			Object.defineProperty(new File(["x"], name, { type }), "size", { value: size });
		const LARGE = 21 * 1024 * 1024;
		expect(problemOf(file("a.zip", "application/zip"))).toBe("unsupported");
		expect(problemOf(file("a.csv", "text/csv", 0))).toBe("empty");
		expect(problemOf(file("a.pdf", "application/pdf", LARGE))).toBe("too_large");
		expect(problemOf(file("a.jpg", "image/jpeg", LARGE))).toBeNull();
		expect(problemOf(file("a.xlsx", ""))).toBeNull();
	});
});
