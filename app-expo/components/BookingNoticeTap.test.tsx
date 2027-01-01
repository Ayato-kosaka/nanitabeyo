/** 予約のプッシュ通知のタップで、1 回だけ正しい画面を開く。ほかの通知には何もしない */
import { act } from "react";
import TestRenderer from "react-test-renderer";
import { BookingNoticeTap } from "@/components/BookingNoticeTap";

const mockPush = jest.fn();
const mockClear = jest.fn();
const mockSetCategory = jest.fn((..._input: unknown[]) => Promise.resolve());
let mockResponse: unknown = null;
let mockNavigation: { key: string } | undefined;
jest.mock("expo-notifications", () => ({
	useLastNotificationResponse: () => mockResponse,
	clearLastNotificationResponse: () => mockClear(),
	setNotificationCategoryAsync: (...input: unknown[]) => mockSetCategory(...input),
}));
jest.mock("expo-router", () => {
	const router = { push: (...input: unknown[]) => mockPush(...input) };
	return { useRouter: () => router, useRootNavigationState: () => mockNavigation };
});
jest.mock("@/hooks/useLocale", () => ({ useLocale: () => ({ locale: "ja-JP" }) }));
jest.mock("@/hooks/useLogger", () => {
	const logFrontendEvent = jest.fn();
	return { useLogger: () => ({ logFrontendEvent }) };
});

const ID = "00000000-0000-4000-8000-000000000001";
const tap = (data: unknown, actionIdentifier = "expo.modules.notifications.actions.DEFAULT") => ({
	actionIdentifier,
	notification: { request: { identifier: "n1", content: { data } } },
});
const booking = { type: "booking", kind: "reminder", reservationId: ID, restaurantId: null };
let screen: TestRenderer.ReactTestRenderer;
const render = () => act(async () => void (screen = TestRenderer.create(<BookingNoticeTap />)));
beforeEach(() => {
	jest.clearAllMocks();
	mockNavigation = { key: "root" };
});
afterEach(() => act(() => screen.unmount()));

it("前日の確認の «来店する» で予約の画面を開き、同じ通知では 2 度開かない", async () => {
	mockResponse = tap(booking, "visit");
	mockNavigation = undefined;
	await render();
	// 画面の準備が出来るまでは遷移しない（遷移するとアプリが落ちる）
	expect(mockPush).not.toHaveBeenCalled();
	mockNavigation = { key: "root" };
	await act(async () => screen.update(<BookingNoticeTap />));
	await act(async () => screen.update(<BookingNoticeTap />));
	expect(mockPush).toHaveBeenCalledTimes(1);
	expect(mockPush).toHaveBeenCalledWith({
		pathname: "/[locale]/bookings/[bookingId]",
		params: { locale: "ja-JP", bookingId: ID, reply: "visit" },
	});
	expect(mockClear).toHaveBeenCalledTimes(1);
	expect(mockSetCategory.mock.calls[0]).toMatchObject([
		"booking_reminder",
		[{ identifier: "visit" }, { identifier: "cancel", options: { opensAppToForeground: true } }],
	]);
});

it("いいねなど、予約ではない通知には何もしない", async () => {
	mockResponse = tap({ notificationId: "x" });
	await render();
	expect(mockPush).not.toHaveBeenCalled();
	expect(mockClear).not.toHaveBeenCalled();
});

it("コメント・返信の通知では、そのコメントを指定してお知らせを開く（#2403）", async () => {
	mockResponse = tap({ type: "dish_review_comments", commentId: ID });
	await render();
	await act(async () => screen.update(<BookingNoticeTap />));
	expect(mockPush.mock.calls).toEqual([
		[{ pathname: "/[locale]/(tabs)/notifications", params: { locale: "ja-JP", commentId: ID } }],
	]);
	expect(mockClear).toHaveBeenCalledTimes(1);
});
