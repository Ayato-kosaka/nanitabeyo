import { describe, expect, it } from "vitest";
import { GUEST_LOCALES } from "../../../lib/i18n";
import { payMessages } from "./messages";
import { nextOf } from "./PayFlow";

const holes = (text: string) => (text.match(/\{\w+\}/g) ?? []).sort();

describe("客のカードの画面", () => {
	it("5 言語にそろっていて、差し込む所も同じ", () => {
		for (const locale of GUEST_LOCALES) {
			const own =
				locale === "ja" ? payMessages.ja : locale === "en" ? payMessages.en : (payMessages.guest[locale] ?? {});
			expect(Object.keys(own).sort(), locale).toEqual(Object.keys(payMessages.ja).sort());
			for (const [key, text] of Object.entries(own)) {
				expect(holes(text!), `${locale}.${key}`).toEqual(holes(payMessages.ja[key as keyof typeof payMessages.ja]));
			}
		}
	});
	it("支払いのあとは、予約の確認の画面にしか戻さない", () => {
		expect(nextOf("/m/abc_DEF-1")).toBe("/m/abc_DEF-1");
		for (const raw of [null, "", "//evil.example", "https://evil.example/m/a", "/m/a?x=1", "/m/a/../b", "/app"]) {
			expect(nextOf(raw)).toBeNull();
		}
	});
});
