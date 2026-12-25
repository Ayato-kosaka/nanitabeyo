/** 予約を受け付けていない・停止している店舗の画面（#2236） */
import React, { act } from "react";
import { Text } from "react-native";
import TestRenderer from "react-test-renderer";
import type { GuestBookingPage } from "@shared/contracts/guestBooking";

jest.mock("lucide-react-native", () => new Proxy({}, { get: () => () => null }));
jest.mock("@/components/SkeletonShimmer", () => ({ SkeletonShimmer: () => null }));
jest.mock("@/hooks/useLogger", () => ({ useLogger: () => ({ logFrontendEvent: jest.fn() }) }));
jest.mock("@/features/booking/components/StoreLine", () => ({ StoreLine: () => null }));
jest.mock("@/features/booking/components/BookingFrame", () => ({
	BookingFrame: ({ children, footer }: { children: (o: object) => React.ReactNode; footer: React.ReactNode }) => [
		children({}),
		footer,
	],
}));
jest.mock("@/features/booking/components/SubmitButton", () => {
	const { Text: Label } = jest.requireActual("react-native");
	return { SubmitButton: ({ label }: { label: string }) => <Label>{label}</Label> };
});

import { BookingClosed } from "./BookingStates";
import i18n from "@/lib/i18n";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const textOf = (page: Partial<GuestBookingPage>): string => {
	let tree!: TestRenderer.ReactTestRenderer;
	act(() => {
		tree = TestRenderer.create(
			<BookingClosed
				title="予約する"
				onBack={jest.fn()}
				testID="booking"
				api={{} as never}
				page={
					{
						storeName: "見本酒場",
						state: "paused",
						pausedUntilMs: null,
						storePhone: null,
						timeZone: "Asia/Tokyo",
						...page,
					} as GuestBookingPage
				}
			/>,
		);
	});
	const text = tree.root
		.findAllByType(Text)
		.map((node) => node.props.children)
		.join("\n");
	act(() => tree.unmount());
	return text;
};

const initialLocale = i18n.locale;
afterEach(() => {
	i18n.locale = initialLocale;
});

it("電話番号の無い店舗では、電話を案内せず、店舗詳細へ戻る操作を置く", () => {
	i18n.locale = "ja-JP";
	expect(textOf({})).not.toContain("お電話ください");
	expect(textOf({})).toContain("店舗詳細へ戻る");
	expect(textOf({ pausedUntilMs: Date.UTC(2027, 0, 9, 9, 0) })).toMatch(/に受付を再開します。/);
	expect(textOf({ pausedUntilMs: Date.UTC(2027, 0, 9, 9, 0) })).not.toContain("お電話ください");
	expect(textOf({ storePhone: "+81300001234" })).toContain("お急ぎの場合は、店舗へお電話ください。");
});

it("アラビア語では、電話番号の前に、左から右の順に固定する文字を置く（逆の順に並ぶため）", () => {
	i18n.locale = "ar-SA";
	expect(textOf({ storePhone: "+81300001234" })).toContain("\u200e03-0000-1234");
	i18n.locale = "ja-JP";
	expect(textOf({ storePhone: "+81300001234" })).not.toContain("\u200e");
});

it("受け付けていない店舗に電話番号が無い場合は、店舗への連絡を案内しない（連絡する手段が画面に無いため）", () => {
	i18n.locale = "ja-JP";
	expect(textOf({ state: "off" })).toContain("ネット予約は受け付けていません");
	expect(textOf({ state: "off" })).not.toContain("ご連絡ください");
	expect(textOf({ state: "off", storePhone: "+81300001234" })).toContain("店舗へ直接ご連絡ください");
});
