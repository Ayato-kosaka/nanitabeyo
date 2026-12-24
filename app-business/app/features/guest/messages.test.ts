import { describe, expect, it } from "vitest";
import { GUEST_LOCALES, toGuestLocale, type Messages } from "../../lib/i18n";
import { couponTextMessages } from "../coupons/guestMessages";
import { wishMessages } from "./contactMessages";
import { manageMessages } from "./manageMessages";
import { guestMessages } from "./messages";

const holes = (text: string) => (text.match(/\{\w+\}/g) ?? []).sort();

describe("客のページの文言", () => {
	const all: [string, Messages<string>][] = [
		["予約", guestMessages],
		["確認・取消", manageMessages],
		["品目と目的", wishMessages],
		["クーポン", couponTextMessages],
	];
	it.each(all)("%s: 5 言語にそろっていて、差し込む所も同じ", (_, messages) => {
		for (const locale of GUEST_LOCALES) {
			const own = locale === "ja" ? messages.ja : locale === "en" ? messages.en : (messages.guest[locale] ?? {});
			expect(Object.keys(own), locale).toEqual(Object.keys(messages.ja));
			for (const [key, text] of Object.entries(own)) {
				expect(text?.trim(), `${locale}.${key}`).toBeTruthy();
				expect(holes(text!), `${locale}.${key}`).toEqual(holes(messages.ja[key]!));
			}
		}
	});
	it("端末の言語から、客のページの言語を選ぶ", () => {
		const tags = ["ja-JP", "en-AU", "zh-TW", "zh-Hant-HK", "zh-HK", "zh-CN", "zh", "ko-KR", "fr-FR"];
		expect(tags.map(toGuestLocale)).toEqual([
			"ja",
			"en",
			"zh-Hant",
			"zh-Hant",
			"zh-Hant",
			"zh-Hans",
			"zh-Hans",
			"ko",
			null,
		]);
	});
});
