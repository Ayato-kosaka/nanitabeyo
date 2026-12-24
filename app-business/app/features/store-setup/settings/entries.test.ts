import { describe, expect, it } from "vitest";
import { SCREENS, type Access } from "../../../nav/screens";
import { ENTRIES, searchEntries } from "./entries";

const everyone: Access = { can: () => true, isSharedDevice: false, isDemo: false };
const titles = (text: string, access = everyone) => searchEntries(text, "s", access).map((entry) => entry.title);

describe("設定を探す", () => {
	it.each(["LO", "ＬＯ", "ラストオーダー", "らすとおーだー"])("%s でラストオーダーが出る", (text) => {
		expect(titles(text)).toContain("ラストオーダー");
	});
	it("ほかの台帳で覚えた言葉でも見つかる", () => {
		expect(titles("最終受付")).toEqual(["最終入店"]);
		expect(titles("キャンセル待ち")).toEqual(["キャンセル待ち"]);
		expect(titles("臨時休業")).toEqual(["臨時休業"]);
	});
	it("店舗ページ・メニュー・会社の設定も、同じ欄で見つかる", () => {
		expect(titles("インポート 顧客")).toEqual(["顧客リストの取り込み"]);
		expect(titles("請求書")).toEqual(["利用料と請求書"]);
		expect(titles("品切れ")).toEqual(["売り切れの設定"]);
		expect(titles("画像")).toContain("店舗の写真");
		expect(searchEntries("操作履歴", "s", everyone)[0]?.to).toBe("/app/org/audit");
	});
	it("登録した画面がすべて実在する", () => {
		// 画面のパスを変えたとき、検索の結果から黙って消えないようにする
		for (const entry of ENTRIES) {
			const access: Access = { ...everyone, features: SCREENS.flatMap((screen) => screen.feature ?? []) };
			expect(searchEntries(entry.title, "s", access).map((found) => found.title)).toContain(entry.title);
		}
	});
	it("語を足すと絞れる。空なら何も出さない", () => {
		expect(titles("卓 連結")).toEqual(["連結する卓の組み合わせ"]);
		expect(titles("  ")).toEqual([]);
	});
	it("いまの役割で開けない画面は出さない", () => {
		const access: Access = { ...everyone, can: (permission) => permission !== "floor:write" };
		expect(titles("配置図", access)).toEqual([]);
	});
});
