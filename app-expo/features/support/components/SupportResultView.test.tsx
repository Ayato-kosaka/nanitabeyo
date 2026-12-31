import type { MySupports, SupportResult } from "@shared/contracts/supports";
import React, { act } from "react";
import TestRenderer from "react-test-renderer";
import i18n from "@/lib/i18n";
import { SupportPaidView, SupportResultView } from "./SupportResultView";
import { SupportsView } from "./SupportsView";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const initialLocale = i18n.locale;
beforeAll(() => {
	i18n.locale = "ja-JP";
});
afterAll(() => {
	i18n.locale = initialLocale;
});

jest.mock("@/hooks/useLocale", () => ({ useLocale: () => ({ locale: "ja-JP" }) }));
jest.mock("@/hooks/useHaptics", () => ({
	useHaptics: () => ({ lightImpact: jest.fn(), selectionChanged: jest.fn() }),
}));

const DAY = 86_400_000;
const NOW = Date.parse("2027-01-10T12:00:00+09:00");
const result: SupportResult = {
	id: "support-1",
	status: "running",
	restaurant: { id: "store-1", name: "見本酒場" },
	thumbnailUrl: null,
	currency: "JPY",
	amountMinor: 4000,
	chargeMinor: 4321,
	startsOn: "2026-12-25",
	endsOn: "2027-01-23",
	endsMs: Date.parse("2027-01-24T00:00:00+09:00"),
	newPostCount: 2,
	posts: [
		{ dishMediaId: "a", dishName: "唐揚げ", thumbnailUrl: "https://example.test/a.jpg" },
		{ dishMediaId: "b", dishName: "おにぎり", thumbnailUrl: null },
	],
	counts: { mapOpen: { now: 48, before: 31 }, reservation: { now: 7, before: 5 }, visit: { now: 4, before: 6 } },
	distribution: null,
	refund: null,
};

let tree: TestRenderer.ReactTestRenderer;
const render = (element: React.ReactElement) =>
	act(() => {
		tree = TestRenderer.create(element);
	});
const texts = () => {
	const read = (node: TestRenderer.ReactTestRendererJSON | string): string =>
		typeof node === "string" ? node : `${(node.children ?? []).map(read).join("")}${node.type === "Text" ? "|" : ""}`;
	const json = tree.toJSON();
	return (Array.isArray(json) ? json : json ? [json] : []).map(read).join("");
};
const has = (testID: string) => tree.root.findAllByProps({ testID }).length > 0;

beforeAll(() => jest.useFakeTimers().setSystemTime(NOW));
afterAll(() => jest.useRealTimers());
afterEach(() => act(() => tree.unmount()));

const show = (change: Partial<SupportResult> = {}) =>
	render(<SupportResultView result={{ ...result, ...change }} onOpenStore={jest.fn()} />);

describe("応援の結果", () => {
	it("集計中は、残りの日数と、応援の前の同じ日数の数を並べる", () => {
		show();
		expect(texts()).toContain("残り14日");
		expect(texts()).toContain("応援の後の16日|応援の前の30日|");
		expect(texts()).toContain("地図を開いた人|48人|31人|");
		expect(texts()).toContain("予約した人|7人|5人|");
		expect(texts()).toContain("来店した人|4人|6人|");
	});

	it("予約台帳を使っていない店舗では、予約と来店の行を出さない", () => {
		show({ counts: { ...result.counts, reservation: null, visit: null } });
		expect(texts()).toContain("地図を開いた人|");
		expect(texts()).not.toContain("予約した人");
		expect(texts()).not.toContain("来店した人");
	});

	it("分配済みは、人数と報酬の合計と日付を出す", () => {
		show({ status: "distributed", distribution: { people: 7, totalMinor: 1234, on: "2027-01-24" } });
		expect(texts()).toContain("投稿した7人へ、合計 1,234円を分配しました");
		expect(texts()).toContain("分配日\u20031月24日(日)|集計の期間\u2003");
		expect(texts()).not.toContain("残り");
	});

	it("集計中は、投稿や成果が無い場合に全額を返金することを示す", () => {
		show();
		expect(texts()).toContain("応援 4,000円|お支払いの合計 4,321円|");
		expect(has("support-refund-rule")).toBe(true);
		act(() => tree.unmount());
		show({ status: "distributed", distribution: { people: 7, totalMinor: 1234, on: "2027-01-24" } });
		expect(has("support-refund-rule")).toBe(false);
	});

	it("投稿が無く全額を返金したときは、返金した額と日付を出し、投稿と数は出さない", () => {
		show({ status: "refunded", newPostCount: 0, posts: [], refund: { totalMinor: 4321, on: "2027-01-24" } });
		expect(texts()).toContain("対象の投稿がなかったため、\n4,321円を全額返金しました|返金日\u20031月24日(日)|");
		expect(has("support-counts")).toBe(false);
		expect(has("support-posts")).toBe(false);
	});

	it("投稿はあったが数が 0 で返金したときは、その理由と、投稿と数を出す", () => {
		const none = { now: 0, before: 3 };
		show({
			status: "refunded",
			counts: { mapOpen: none, reservation: none, visit: none },
			refund: { totalMinor: 4321, on: "2027-01-24" },
		});
		expect(texts()).toContain("地図を開いた人などが0人だったため、\n4,321円を全額返金しました");
		expect(texts()).not.toContain("対象の投稿がなかった");
		expect(has("support-counts")).toBe(true);
		expect(has("support-posts")).toBe(true);
	});

	it("期間が終わってから分配か返金が決まるまでは、集計中と出す", () => {
		show({ endsMs: NOW - DAY });
		expect(texts()).toContain("集計中");
		expect(texts()).not.toContain("残り");
	});
});

it("支払いの直後は、支払った額・期間・返金する場合と、次に確認する場所を示す", () => {
	const onSeeResult = jest.fn();
	render(<SupportPaidView result={result} onSeeResult={onSeeResult} />);
	expect(texts()).toContain("お支払いの合計|4,321円|集計の期間|12月25日(金)〜1月23日(土)|");
	expect(has("support-refund-rule")).toBe(true);
	expect(texts()).toContain("マイページの「店舗を応援する」");
	const button = tree.root.findAll((node) => node.props.testID === "support-see-result" && !!node.props.onPress)[0]!;
	act(() => button.props.onPress());
	expect(onSeeResult).toHaveBeenCalled();
});

describe("店舗を応援する", () => {
	const mine = (items: MySupports["items"]) => ({ currency: "JPY", monthMinor: 4000, periodDays: 14, items });

	it("応援した店舗の行に、応援額・残りの日数・新しい投稿の件数を出す", () => {
		render(<SupportsView mine={mine([result])} onOpen={jest.fn()} />);
		expect(texts()).toContain("今月に支払った応援額|4,000円|");
		expect(texts()).toContain("見本酒場|応援 4,000円・残り14日|新しい投稿 2件|");
	});

	it("まだ応援が無い場合は、応答の日数で仕組みを出し、0 円とは書かない", () => {
		render(<SupportsView mine={mine([])} onOpen={jest.fn()} />);
		expect(texts()).toContain("応援した店舗はまだありません|");
		expect(texts()).toContain("応援の開始から14日間");
		expect(texts()).toContain("応援した人へ全額を返金します");
		expect(texts()).not.toContain("今月に支払った応援額");
	});
});
