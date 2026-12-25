/*
#843【回帰】検索結果 0 件のフォールバックは、確認後に外部ブラウザへ直行していたのを
アプリ内地図（`showMapsEmbedModal`, mode=search）へ変えた。
ダイアログの「Google マップで開く」を押したときに、外部 URL を直接開かず、埋め込みモーダルを
正しいパラメータ（mode/q/center/hl/externalUrl）で開くことだけを固定する。
（`openExternalUrl` を直接呼ばなくなったこと自体も、mock の呼び出し回数 0 件で確認する）
*/
import React from "react";
import TestRenderer, { act } from "react-test-renderer";

const mockShowDialog = jest.fn();
jest.mock("@/contexts/DialogProvider", () => ({ useDialog: () => ({ showDialog: mockShowDialog }) }));

const mockShowMapsEmbedModal = jest.fn();
jest.mock("@/features/maps/hooks/useMapsEmbedModal", () => ({
	useMapsEmbedModal: () => ({ showMapsEmbedModal: mockShowMapsEmbedModal }),
}));

const mockLogFrontendEvent = jest.fn();
jest.mock("@/hooks/useLogger", () => ({ useLogger: () => ({ logFrontendEvent: mockLogFrontendEvent }) }));

const mockOpenExternalUrl = jest.fn(async (_url: string) => {});
jest.mock("@/lib/openExternalUrl", () => ({ openExternalUrl: (url: string) => mockOpenExternalUrl(url) }));

jest.mock("@/lib/i18n", () => ({ __esModule: true, default: { t: (key: string) => key } }));

import { googleMapsFallbackReasonFor, useGoogleMapsFallback } from "./useGoogleMapsFallback";

function renderHook<T>(hook: () => T): T {
	let captured!: T;
	const Harness = () => {
		captured = hook();
		return null;
	};
	act(() => {
		TestRenderer.create(React.createElement(Harness));
	});
	return captured;
}

describe("useGoogleMapsFallback", () => {
	afterEach(() => {
		jest.clearAllMocks();
	});

	it("「Google マップで開く」は、外部ブラウザではなくアプリ内地図モーダル（mode=search）を開く", () => {
		const { showGoogleMapsFallbackDialog } = renderHook(() =>
			useGoogleMapsFallback({ source: "search_result_screen" }),
		);

		showGoogleMapsFallbackDialog({
			reason: "empty",
			entriesKey: "key1",
			category: "ラーメン",
			location: { latitude: 35.6, longitude: 139.7 },
			locale: "ja-JP",
			onRetry: jest.fn(),
		});

		expect(mockShowDialog).toHaveBeenCalledTimes(1);
		const options = mockShowDialog.mock.calls[0][1];

		act(() => {
			options.onCancel();
		});

		expect(mockOpenExternalUrl).not.toHaveBeenCalled();
		expect(mockShowMapsEmbedModal).toHaveBeenCalledWith({
			mode: "search",
			q: "ラーメン",
			center: { latitude: 35.6, longitude: 139.7 },
			hl: "ja",
			title: "ラーメン",
			externalUrl: expect.stringContaining("https://www.google.com/maps/search/"),
			source: "search_result_screen",
		});
	});

	it("ダイアログの外を押して閉じたときは dismiss をログするだけで、モーダルは開かない", () => {
		const { showGoogleMapsFallbackDialog } = renderHook(() =>
			useGoogleMapsFallback({ source: "search_result_screen" }),
		);

		showGoogleMapsFallbackDialog({
			reason: "empty",
			category: "寿司",
			location: { latitude: 35.0, longitude: 135.0 },
			locale: "en-US",
			onRetry: jest.fn(),
		});

		const options = mockShowDialog.mock.calls[0][1];
		act(() => {
			options.onHide("dismiss");
		});

		expect(mockShowMapsEmbedModal).not.toHaveBeenCalled();
		expect(mockLogFrontendEvent).toHaveBeenCalledWith(
			expect.objectContaining({ event_name: "google_maps_fallback_dismissed" }),
		);
	});
	/*
	#843【回帰】**«0 件だった» と «取れなかった» を 1 つのイベントに混ぜない。**

	このダイアログは `ids.length === 0` で出るので、Places の日次上限（429）で
	取得が失敗したときも «条件に合う店が無い» と同じ見た目・同じログになっていた。
	本番 30 日の実測で 5,627 件のうち 3,021 件（53.7%）が «直前に bulk-import で 429» で、
	09-11 以降は日ごとに **ほぼ 100%** がそれだった（09-26 は 87/87）。
	#843 の coverage をこのイベントで測っている限り、混ざっていると進捗が読めない。

	⚠️ 値ではなく «形» を固定する: 3 つのイベントすべてが原因を持つこと、
	そして dismissed の `reason`（閉じ方）を原因で上書きしないこと。
	*/
	it.each([["empty"], ["fetch_failed"]] as const)("shown / opened の両方に fallbackReason=%s を載せる", (reason) => {
		const { showGoogleMapsFallbackDialog } = renderHook(() =>
			useGoogleMapsFallback({ source: "search_result_screen" }),
		);

		showGoogleMapsFallbackDialog({
			reason,
			entriesKey: "key1",
			category: "ラーメン",
			location: { latitude: 35.6, longitude: 139.7 },
			locale: "ja-JP",
			onRetry: jest.fn(),
		});

		expect(mockLogFrontendEvent).toHaveBeenCalledWith(
			expect.objectContaining({
				event_name: "google_maps_fallback_dialog_shown",
				payload: expect.objectContaining({ fallbackReason: reason }),
			}),
		);

		act(() => {
			mockShowDialog.mock.calls[0][1].onCancel();
		});

		expect(mockLogFrontendEvent).toHaveBeenCalledWith(
			expect.objectContaining({
				event_name: "google_maps_fallback_opened",
				payload: expect.objectContaining({ fallbackReason: reason }),
			}),
		);
	});

	it("dismissed は原因と «閉じ方» を別の名前で持つ（既存の reason の意味を変えない）", () => {
		const { showGoogleMapsFallbackDialog } = renderHook(() =>
			useGoogleMapsFallback({ source: "search_result_screen" }),
		);

		showGoogleMapsFallbackDialog({
			reason: "fetch_failed",
			category: "寿司",
			location: { latitude: 35.0, longitude: 135.0 },
			locale: "ja-JP",
			onRetry: jest.fn(),
		});

		act(() => {
			mockShowDialog.mock.calls[0][1].onHide("dismiss");
		});

		expect(mockLogFrontendEvent).toHaveBeenCalledWith(
			expect.objectContaining({
				event_name: "google_maps_fallback_dismissed",
				payload: expect.objectContaining({
					fallbackReason: "fetch_failed",
					// ⚠️ 以前からある `reason` は «閉じ方»。原因で上書きしていないこと
					reason: "dismiss",
				}),
			}),
		);
	});

	// #2234 理由ごとに、案内と操作を分ける
	const LOCATION = { latitude: 35.6, longitude: 139.7 };
	it.each([
		["empty", LOCATION, "Search.googleMapsFallback.empty", "chooseOther", "confirm"],
		["empty", null, "Search.googleMapsFallback.empty", "chooseOther", "cancel"],
		["fetch_failed", LOCATION, "Booking.errorServer", "Common.retry", "confirm"],
		["fetch_failed", null, "Booking.errorServer", "Common.retry", "cancel"],
		["offline", LOCATION, "Booking.errorOffline", "Common.retry", "cancel"],
	] as const)("%s（場所 %p）は、%s と案内する", (reason, location, message, ok, cancel) => {
		const onRetry = jest.fn();
		const onChooseOther = jest.fn();
		renderHook(() => useGoogleMapsFallback({ source: "search_result_screen" })).showGoogleMapsFallbackDialog({
			reason,
			category: "焼き鳥",
			location,
			locale: "ja-JP",
			onRetry,
			onChooseOther,
		});
		const [shown, options] = mockShowDialog.mock.calls[0];
		const keyOf = (name: string) => (name.includes(".") ? name : `Search.googleMapsFallback.${name}`);
		expect([shown, options.okLabel, options.cancelLabel]).toEqual([message, keyOf(ok), keyOf(cancel)]);

		act(() => options.onConfirm());
		expect(onRetry).toHaveBeenCalledTimes(reason === "empty" ? 0 : 1);
		expect(onChooseOther).toHaveBeenCalledTimes(reason === "empty" ? 1 : 0);
		act(() => options.onCancel?.());
		expect(mockShowMapsEmbedModal).toHaveBeenCalledTimes(cancel === "confirm" ? 1 : 0);
	});

	it("再試行と地図は、閉じたものとして記録しない", () => {
		renderHook(() => useGoogleMapsFallback({ source: "search_result_screen" })).showGoogleMapsFallbackDialog({
			reason: "fetch_failed",
			category: "焼き鳥",
			location: LOCATION,
			locale: "ja-JP",
			onRetry: jest.fn(),
		});
		mockLogFrontendEvent.mockClear();
		act(() => {
			mockShowDialog.mock.calls[0][1].onHide("confirm");
			mockShowDialog.mock.calls[0][1].onHide("cancel");
		});
		expect(mockLogFrontendEvent).not.toHaveBeenCalled();
	});

	it.each([
		[null, false, "empty"],
		[undefined, false, "empty"],
		// 空文字は «エラー無し» として扱う（i18n が空を返しても失敗を名乗らない）
		["", false, "empty"],
		["データの読み込みに失敗しました: 429", false, "fetch_failed"],
		["データの読み込みに失敗しました", true, "offline"],
	] as const)("error=%p・isOffline=%p なら %s", (error, isOffline, expected) => {
		expect(googleMapsFallbackReasonFor(error, isOffline)).toBe(expected);
	});
});
