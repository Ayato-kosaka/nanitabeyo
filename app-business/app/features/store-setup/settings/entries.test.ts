import { describe, expect, it } from "vitest";
import type { Access } from "../../../nav/screens";
import { searchEntries } from "./entries";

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
	it("語を足すと絞れる。空なら何も出さない", () => {
		expect(titles("卓 連結")).toEqual(["つなげて使う卓の組み合わせ"]);
		expect(titles("  ")).toEqual([]);
	});
	it("いまの役割で開けない画面は出さない", () => {
		const access: Access = { ...everyone, can: (permission) => permission !== "floor:write" };
		expect(titles("配置図", access)).toEqual([]);
	});
});
