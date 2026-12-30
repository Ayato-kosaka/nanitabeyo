/**
 * #528 候補タップ時にキーボードを閉じる責務が「子（オートコンプリート側）」にあることを守るテスト。
 *
 * 背景（Issue #528）:
 * 以前は親（`BlurModal` の `KeyboardAvoidingView`）が「すべてのタップ**開始**で `Keyboard.dismiss()`」
 * していたため、候補タップが押下成立前に潰れていた。親からその副作用を外した以上、
 * キーボードを閉じるのは候補を押した子自身の仕事になる。
 *
 * ここで固定するのは
 *   1. 候補押下で `onSelectSuggestion` が実際に呼ばれること（選択が成立すること）
 *   2. そのとき `Keyboard.dismiss()` を子が自分で呼ぶこと
 *   3. 呼ぶのはタップ「開始」ではなく `onPress`（＝押下が成立した後）であること
 * 3 は、親の実装で起きていた事故を子側で繰り返さないための歯止め。
 */
import React, { act, useState } from "react";
import TestRenderer from "react-test-renderer";
import { Keyboard, TextInput } from "react-native";
import type { AutocompleteLocation } from "@shared/api/v1/res";

// lucide のアイコンは名前ごとに export されるため Proxy で一括スタブ化する
jest.mock(
	"lucide-react-native",
	() =>
		new Proxy(
			{},
			{
				get: (_target, prop) =>
					prop === "__esModule"
						? true
						: function MockIcon() {
								return null;
							},
			},
		),
);
jest.mock("@/components/LoadingIndicator", () => ({ LoadingIndicator: () => null }));
jest.mock("@/lib/i18n", () => ({ __esModule: true, default: { t: (key: string) => key } }));
jest.mock("@/hooks/useHaptics", () => ({ useHaptics: () => ({ lightImpact: jest.fn() }) }));

let mockSuggestions: AutocompleteLocation[] = [];
jest.mock("@/hooks/useLocationSearch", () => ({
	useLocationSearch: () => ({
		suggestions: mockSuggestions,
		status: "success",
		searchLocations: async () => {},
		clearSuggestions: jest.fn(),
	}),
}));

import { LocationAutocomplete, type RecentLocation } from "./LocationAutocomplete";

const TEST_ID = "location-autocomplete";

const shibuya = {
	place_id: "place-shibuya",
	text: "渋谷駅",
	mainText: "渋谷駅",
	secondaryText: "東京都渋谷区",
	types: ["train_station"],
} as unknown as AutocompleteLocation;

const recentShibuya: RecentLocation = {
	location: { latitude: 35.658, longitude: 139.701 },
	address: "country:JP, locality:Tokyo",
	localLanguageCode: "ja",
	locationQuery: "渋谷駅",
};

describe("#528 LocationAutocomplete の候補タップ", () => {
	let renderer: TestRenderer.ReactTestRenderer;
	let dismissSpy: jest.SpyInstance;

	beforeEach(() => {
		(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
		mockSuggestions = [];
		dismissSpy = jest.spyOn(Keyboard, "dismiss").mockImplementation(() => {});
	});

	afterEach(() => {
		act(() => renderer?.unmount());
		jest.restoreAllMocks();
	});

	/** 値を入れて focus させ、候補パネルが出た状態にする */
	const mountFocused = (props: Partial<React.ComponentProps<typeof LocationAutocomplete>> = {}) => {
		act(() => {
			renderer = TestRenderer.create(
				<LocationAutocomplete
					value="渋谷"
					onChangeText={jest.fn()}
					onSelectSuggestion={jest.fn()}
					testID={TEST_ID}
					{...props}
				/>,
			);
		});
		// autofocus は実 TextInput の focus() を呼ぶだけで onFocus は発火しないため、明示的に起こす
		act(() => renderer.root.findByProps({ testID: `${TEST_ID}-input` }).props.onFocus());
		return renderer;
	};

	it("候補を押すと onSelectSuggestion が呼ばれ、キーボードは子が自分で閉じる", () => {
		mockSuggestions = [shibuya];
		const onSelectSuggestion = jest.fn();
		mountFocused({ onSelectSuggestion });

		const row = renderer.root.findByProps({ testID: `${TEST_ID}-suggestion-0` });
		act(() => row.props.onPress());

		expect(onSelectSuggestion).toHaveBeenCalledWith(shibuya);
		expect(dismissSpy).toHaveBeenCalledTimes(1);
	});

	it("キーボードを閉じるのはタップ開始ではなく onPress（押下成立後）である", () => {
		mockSuggestions = [shibuya];
		mountFocused();

		const row = renderer.root.findByProps({ testID: `${TEST_ID}-suggestion-0` });
		// タップ開始のレスポンダ交渉だけを起こす。ここで閉じると押下が潰れる（#528 の事故）
		act(() => {
			row.props.onStartShouldSetResponder?.({});
		});
		expect(dismissSpy).not.toHaveBeenCalled();

		act(() => row.props.onPress());
		expect(dismissSpy).toHaveBeenCalledTimes(1);
	});

	it("「最近使った場所」を押したときも同じくキーボードを閉じて選択を通す", () => {
		const onSelectRecentLocation = jest.fn();
		mountFocused({ value: "", recentLocations: [recentShibuya], onSelectRecentLocation });

		const row = renderer.root.findByProps({ testID: `${TEST_ID}-recent-location-0` });
		act(() => row.props.onPress());

		expect(onSelectRecentLocation).toHaveBeenCalledWith(recentShibuya);
		expect(dismissSpy).toHaveBeenCalledTimes(1);
	});
});

/**
 * 候補を選んだ直後（100ms 以内）に入力をやり直したとき、入力の途中でフォーカスを外さないこと。
 * 予約した blur が後から実行されると、入力欄に文字があるのに候補が表示されない。
 */
describe("LocationAutocomplete で候補を選んだ直後の入力のやり直し", () => {
	let renderer: TestRenderer.ReactTestRenderer;
	const input = () => renderer.root.findByProps({ testID: `${TEST_ID}-input` });
	const press = (id: string) => act(() => renderer.root.findByProps({ testID: `${TEST_ID}-${id}` }).props.onPress());
	const isOpen = () => renderer.root.findAllByProps({ testID: `${TEST_ID}-suggestion-0` }).length > 0;
	const blur = jest.fn();

	const Host = () => {
		const [value, setValue] = useState("渋谷");
		return (
			<LocationAutocomplete value={value} onChangeText={setValue} onSelectSuggestion={jest.fn()} testID={TEST_ID} />
		);
	};

	beforeEach(() => {
		(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
		jest.useFakeTimers();
		blur.mockReset().mockImplementation(() => input().props.onBlur());
		jest.spyOn(Keyboard, "dismiss").mockImplementation(() => {});
		jest.spyOn(TextInput.prototype, "blur").mockImplementation(blur);
		mockSuggestions = [shibuya];
		act(() => {
			renderer = TestRenderer.create(<Host />);
		});
		act(() => input().props.onFocus());
		press("suggestion-0");
	});

	afterEach(() => {
		act(() => renderer.unmount());
		jest.useRealTimers();
		jest.restoreAllMocks();
	});

	it("何もしなければ、フォーカスを外して候補を閉じる", () => {
		act(() => jest.advanceTimersByTime(1000));
		expect(blur).toHaveBeenCalledTimes(1);
		expect(isOpen()).toBe(false);
	});

	// web では、候補を押した時点で先に入力欄のフォーカスが外れる。その後の blur() では onBlur が発火しない
	it("候補を押す前にフォーカスが外れていても、選んだ後は入力中の枠を残さない", () => {
		act(() => jest.advanceTimersByTime(1000));
		act(() => input().props.onFocus());
		expect(input().props.style[1]).toBeTruthy();
		blur.mockImplementation(() => {});
		act(() => input().props.onBlur());
		press("suggestion-0");
		act(() => jest.advanceTimersByTime(1000));
		expect(input().props.style[1]).toBeFalsy();
		expect(isOpen()).toBe(false);
	});

	it("消して入力し直すと、フォーカスを外さず候補を表示する", () => {
		press("clear");
		act(() => input().props.onChangeText("渋谷"));
		act(() => jest.advanceTimersByTime(1000));
		expect(blur).not.toHaveBeenCalled();
		expect(isOpen()).toBe(true);
	});

	it("消さずに入力し直しても、フォーカスを外さず候補を表示する", () => {
		act(() => input().props.onChangeText("渋谷"));
		act(() => jest.advanceTimersByTime(1000));
		expect(blur).not.toHaveBeenCalled();
		expect(isOpen()).toBe(true);
	});
});
