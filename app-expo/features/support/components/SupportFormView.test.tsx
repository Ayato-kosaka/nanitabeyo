import type { SupportForm } from "@shared/contracts/supports";
import React, { act } from "react";
import { ScrollView, StyleSheet } from "react-native";
import TestRenderer from "react-test-renderer";
import { Palettes } from "@/constants/Palette";
import i18n from "@/lib/i18n";
import { SupportFormView } from "./SupportFormView";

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

// 額と率は見本の値。実際の値は API の応答で決まる
const form: SupportForm = {
	restaurant: { id: "store-1", name: "見本酒場" },
	photoUrl: null,
	currency: "JPY",
	minMinor: 1200,
	chargeLimitMinor: 1_000_000,
	suggestedMinor: [1200, 2400, 6000],
	creatorRateBp: 6000,
	feeRateBp: 500,
	startsOn: "2026-12-30",
	endsOn: "2027-01-28",
};

let tree: TestRenderer.ReactTestRenderer;
const onPay = jest.fn();
const onChangeAmount = jest.fn();
const view = (hasFailed = false) => (
	<SupportFormView form={form} isBusy={false} hasFailed={hasFailed} onChangeAmount={onChangeAmount} onPay={onPay} />
);
beforeEach(() => {
	onPay.mockClear();
	onChangeAmount.mockClear();
	act(() => {
		tree = TestRenderer.create(view());
	});
});
afterEach(() => act(() => tree.unmount()));

const node = (testID: string, prop: string) =>
	tree.root.findAll((found) => found.props.testID === testID && found.props[prop] !== undefined)[0]!;
const labelOf = (testID: string) => node(testID, "accessibilityLabel").props.accessibilityLabel as string;
const type = (text: string) => act(() => node("support-amount-input", "onChangeText").props.onChangeText(text));
const has = (testID: string) => tree.root.findAllByProps({ testID }).length > 0;

it("最初は補助の選択の 1 つ目の額を入れ、お支払いの合計をボタンに表示する", () => {
	expect(node("support-amount-input", "value").props.value).toBe("1,200");
	expect(node("support-pay-button", "label").props.label).toBe("支払いへ進む\u20031,260円");
});

it("支払う前に、集計の期間と、全額を返金する場合を示す", () => {
	expect(labelOf("support-period")).toBe("集計の期間 12月30日(水)〜1月28日(木)");
	expect(node("support-refund-rule", "children").props.children).toBe(
		"投稿がない場合や、地図を開いた人などが0人の場合は、全額を返金します。",
	);
});

it("補助の選択に無い額も入力でき、内訳がすぐに変わる", () => {
	type("1234");
	expect(labelOf("support-creators")).toBe("投稿した人への報酬（60%） 740円");
	expect(labelOf("support-operator")).toBe("運営（40%） 494円");
	expect(labelOf("support-fee")).toBe("決済と分配の費用（応援額の5%） 62円");
	expect(labelOf("support-charge")).toBe("お支払いの合計 1,296円");
	act(() => node("support-pay-button", "label").props.onPress());
	expect(onPay).toHaveBeenCalledWith(1234);
});

it("最低額に満たない間は、内訳とお支払いの合計を出さない。最低額以上に戻すと、再び出す", () => {
	expect(has("support-breakdown")).toBe(true);
	for (const text of ["1199", ""]) {
		type(text);
		expect(has("support-breakdown")).toBe(false);
		expect(has("support-charge")).toBe(false);
		expect(has("support-amount-problem")).toBe(true);
		expect(node("support-pay-button", "label").props.isDisabled).toBe(true);
	}
	type("1200");
	expect(has("support-breakdown")).toBe(true);
	expect(labelOf("support-charge")).toBe("お支払いの合計 1,260円");
	expect(node("support-pay-button", "label").props.isDisabled).toBe(false);
});

it("押せない間だけ、ボタンを食べたを記録と同じ灰色にする", () => {
	const { ctaBackgroundDisabled } = Palettes.light;
	expect(node("support-pay-button", "disabled").props.colors).toBeUndefined();
	type("1199");
	expect(node("support-pay-button", "disabled").props.colors).toEqual([ctaBackgroundDisabled, ctaBackgroundDisabled]);
	type("1200");
	expect(node("support-pay-button", "disabled").props.colors).toBeUndefined();
});

it("入力欄を押すと額の全体を選択し、表示を変えない（続けて入力した数字が、元の額の後ろに付かない）", () => {
	const input = () => node("support-amount-input", "onFocus").props;
	expect(input().selectTextOnFocus).toBe(true);
	act(() => input().onFocus({}));
	expect(node("support-amount-input", "value").props.value).toBe("1,200");
	type("6000");
	expect(node("support-amount-input", "value").props.value).toBe("6000");
	act(() => input().onBlur({}));
	expect(node("support-amount-input", "value").props.value).toBe("6,000");
});

it("補助の選択を押すと、その額が入る", () => {
	act(() => node("support-suggested-6000", "onPress").props.onPress());
	expect(node("support-amount-input", "value").props.value).toBe("6,000");
	expect(labelOf("support-charge")).toBe("お支払いの合計 6,300円");
});

it("支払いのページを開けなかったときは、ボタンの上に理由を表示する。額の誤りがあれば、そちらを先に示す", () => {
	expect(has("support-pay-failed")).toBe(false);
	act(() => tree.update(view(true)));
	expect(node("support-pay-failed", "children").props.children).toBe(
		"支払いのページを開けませんでした。もう一度お試しください。",
	);
	expect(node("support-pay-button", "label").props.isDisabled).toBe(false);
	type("1199");
	expect(has("support-pay-failed")).toBe(false);
	expect(has("support-amount-problem")).toBe(true);
});

it("額を変えたときだけ、変更を知らせる（支払いの失敗の文を消すため）", () => {
	act(() => node("support-suggested-1200", "onPress").props.onPress());
	type("1200");
	expect(onChangeAmount).not.toHaveBeenCalled();
	act(() => node("support-suggested-6000", "onPress").props.onPress());
	expect(onChangeAmount).toHaveBeenCalledTimes(1);
	type("1300");
	expect(onChangeAmount).toHaveBeenCalledTimes(2);
});

it("失敗の文が出たら、その分だけ狭くなった本文を、最後の «集計の期間» が見える位置まで送る", () => {
	const scrollToEnd = jest.spyOn(tree.root.findByType(ScrollView).instance, "scrollToEnd").mockImplementation(() => {});
	act(() => tree.update(view()));
	expect(scrollToEnd).not.toHaveBeenCalled();
	act(() => tree.update(view(true)));
	expect(scrollToEnd).toHaveBeenCalledTimes(1);
});

it("補助の選択の枠は、選択中の枠線が太い分だけ中を詰め、幅を変えない", () => {
	const widthOf = (minor: number) => {
		const { style } = node(`support-suggested-${minor}`, "accessibilityState").props;
		const { borderWidth, paddingHorizontal } = StyleSheet.flatten(
			typeof style === "function" ? style({ pressed: false }) : style,
		);
		return borderWidth + paddingHorizontal;
	};
	expect(widthOf(1200)).toBe(widthOf(2400));
	act(() => node("support-suggested-6000", "onPress").props.onPress());
	expect([widthOf(1200), widthOf(6000)]).toEqual([widthOf(2400), widthOf(2400)]);
});

it.each([
	["1199", "応援額は1,200円以上で入力してください"],
	["", "応援額は1,200円以上で入力してください"],
	["999999", "お支払いの合計が1,000,000円未満になる額を入力してください"],
])("%p では支払いへ進めず、理由を 1 行で表示する", (text, reason) => {
	type(text);
	expect(node("support-pay-button", "label").props).toMatchObject({ label: "支払いへ進む", isDisabled: true });
	expect(node("support-amount-problem", "children").props.children).toBe(reason);
	type("2000");
	expect(has("support-amount-problem")).toBe(false);
	expect(node("support-pay-button", "label").props.isDisabled).toBe(false);
});
