import { describe, expect, it } from "vitest";
import { adsMessages } from "./messages";
import { adsOpsMessages } from "./ops/messages";

/** #811 の用語。金額の呼び方が画面によって違うと、店舗が支払う額と、投稿者に分配する額を取り違える */
describe("投稿の募集の用語", () => {
	const entries = (messages: { ja: Readonly<Record<string, string>> }) => Object.entries(messages.ja);
	const all = [...entries(adsMessages), ...entries(adsOpsMessages)];
	it.each(all)("%s: 広告原資・支払額と呼び、業務の文体で書く", (key, text) => {
		expect(text).not.toMatch(/予算|お支払いの(合計|内訳)|カード手数料|ウォレット|ポイント|チャージ|換金|残高/);
		expect(text).not.toMatch(/お試し(の|環境)|取りやめ|\{\w+\}\s?人/);
		if (key.endsWith("Title") && /か[？?]?$/.test(text)) expect(text).toMatch(/？$/);
	});
	it("英語も同じ用語にする", () => {
		expect(adsMessages.en.budget).toBe("Ad budget");
		expect(adsMessages.en.total).toBe("Payment total");
	});
});
