/**
 * #1502 【案A】地点確認の状態表示が「成功は黙って見た目で伝える」を守ることのテスト。
 *
 * 背景: 当初の実装は confirming/confirmed を「地点を確認しています…」「地点が確定しました」
 * という文章で出していたが、オーナーレビューで却下され、案A(成功の文章を消し、入力欄自体を
 * 状態表示にする)が採用された。ここで固定するのは
 *   1. confirming: 入力欄右端にスピナーだけが出て、文章(Text)は一切出ないこと
 *   2. confirmed: 入力欄右端に ✓ が出ること。CONFIRMED_BADGE_DURATION_MS(2000ms) 経過で
 *      黙って消えること(状態 prop は confirmed のままでも表示だけが終わる)
 *   3. confirmed 以外の状態へ遷移したら ✓ が即座に消えること(タイマーを待たない)
 *   4. error: 現行どおり赤の1行+再試行ボタンが出ること(エラーだけが言葉を持つ)
 *
 * スタブ方針は同ディレクトリの LocationAutocomplete.test.tsx (#528) と同じ。
 */
import React, { act } from "react";
import TestRenderer from "react-test-renderer";
import { Text } from "react-native";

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
jest.mock("@/hooks/useLocationSearch", () => ({
	useLocationSearch: () => ({
		suggestions: [],
		status: "idle",
		searchLocations: jest.fn(),
		clearSuggestions: jest.fn(),
	}),
}));

import { LocationAutocomplete } from "./LocationAutocomplete";

const TEST_ID = "location-autocomplete";

describe("#1502 地点確認の状態表示(案A: 成功は文章で語らない)", () => {
	let renderer: TestRenderer.ReactTestRenderer;

	beforeEach(() => {
		(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
		jest.useFakeTimers();
	});

	afterEach(() => {
		act(() => renderer?.unmount());
		jest.useRealTimers();
	});

	const mount = (confirmationStatus: "confirming" | "confirmed" | "error" | null) => {
		act(() => {
			renderer = TestRenderer.create(
				<LocationAutocomplete
					value="渋谷区, 東京都"
					onChangeText={jest.fn()}
					onSelectSuggestion={jest.fn()}
					confirmationStatus={confirmationStatus}
					onRetryConfirmation={jest.fn()}
					testID={TEST_ID}
				/>,
			);
		});
	};

	const update = (confirmationStatus: "confirming" | "confirmed" | "error" | null) => {
		act(() => {
			renderer.update(
				<LocationAutocomplete
					value="渋谷区, 東京都"
					onChangeText={jest.fn()}
					onSelectSuggestion={jest.fn()}
					confirmationStatus={confirmationStatus}
					onRetryConfirmation={jest.fn()}
					testID={TEST_ID}
				/>,
			);
		});
	};

	const countByTestID = (testID: string) => renderer.root.findAllByProps({ testID }).length;
	/** レンダリング済みの全 Text の中身を結合する(成功文言が紛れ込んでいないことの検証用) */
	const allRenderedText = () =>
		renderer.root
			.findAllByType(Text)
			.map((node) => node.props.children)
			.flat()
			.filter((c): c is string => typeof c === "string")
			.join("\n");

	it("confirming: 入力欄右端にスピナーだけが出て、文章は出ない", () => {
		mount("confirming");

		expect(countByTestID(`${TEST_ID}-confirmation-confirming`)).toBeGreaterThan(0);
		expect(countByTestID(`${TEST_ID}-confirmation-confirmed`)).toBe(0);
		expect(countByTestID(`${TEST_ID}-confirmation-error`)).toBe(0);
		// i18n は t(key)=key のスタブなので、確認系の文言キーが 1 つでも描画されていればここに現れる
		expect(allRenderedText()).not.toContain("Search.locationConfirmation");
	});

	it("confirmed: ✓ が一瞬(2000ms)だけ出て、状態 prop は confirmed のままでも黙って消える", () => {
		mount("confirming");
		update("confirmed");

		expect(countByTestID(`${TEST_ID}-confirmation-confirmed`)).toBeGreaterThan(0);
		expect(countByTestID(`${TEST_ID}-confirmation-confirming`)).toBe(0);
		expect(allRenderedText()).not.toContain("Search.locationConfirmation");

		act(() => {
			jest.advanceTimersByTime(1999);
		});
		expect(countByTestID(`${TEST_ID}-confirmation-confirmed`)).toBeGreaterThan(0);

		act(() => {
			jest.advanceTimersByTime(1);
		});
		expect(countByTestID(`${TEST_ID}-confirmation-confirmed`)).toBe(0);
	});

	it("confirmed 以外へ遷移したら ✓ はタイマーを待たず即座に消える", () => {
		mount("confirmed");
		expect(countByTestID(`${TEST_ID}-confirmation-confirmed`)).toBeGreaterThan(0);

		update("confirming");
		expect(countByTestID(`${TEST_ID}-confirmation-confirmed`)).toBe(0);
		expect(countByTestID(`${TEST_ID}-confirmation-confirming`)).toBeGreaterThan(0);
	});

	it("error: 赤の1行+再試行ボタンが出る(エラーだけが言葉を持つ)", () => {
		mount("error");

		expect(countByTestID(`${TEST_ID}-confirmation-error`)).toBeGreaterThan(0);
		expect(countByTestID(`${TEST_ID}-confirmation-retry`)).toBeGreaterThan(0);
		expect(allRenderedText()).toContain("Search.locationConfirmation.error");
		expect(countByTestID(`${TEST_ID}-confirmation-confirming`)).toBe(0);
		expect(countByTestID(`${TEST_ID}-confirmation-confirmed`)).toBe(0);
	});
});

/**
 * E2E(Detox) は、確認中のスピナーを画面から直接探さず、アプリが残した描画の順番で検証する
 * （応答が速いと、探す前に消えているため）。その記録が、描画された表示だけから作られることを守る。
 */
describe("#1579 E2E 用の、確認の表示の描画の記録", () => {
	const layout = (width: number) => ({ nativeEvent: { layout: { x: 0, y: 0, width, height: width } } });

	/** E2E ビルドの設定で読み込み直し、確認の表示を順に出す。記録の文字列を返す（要素が無ければ null） */
	const historyOf = (hook: string | undefined, width: number): string | null => {
		const before = process.env.EXPO_PUBLIC_E2E_TUTORIAL_HOOK;
		if (hook === undefined) delete process.env.EXPO_PUBLIC_E2E_TUTORIAL_HOOK;
		else process.env.EXPO_PUBLIC_E2E_TUTORIAL_HOOK = hook;
		let result: string | null = null;
		jest.isolateModules(() => {
			const { act: isolatedAct } = require("react") as typeof import("react");
			const Renderer = require("react-test-renderer") as typeof import("react-test-renderer");
			const { useE2ELocationConfirmationProbe } =
				require("@/lib/e2e/locationConfirmationProbe") as typeof import("@/lib/e2e/locationConfirmationProbe");
			const { View } = require("react-native") as typeof import("react-native");
			const Probe = () => {
				const probe = useE2ELocationConfirmationProbe(TEST_ID);
				return (
					<>
						<View testID="confirming" {...probe.shownProps("confirming")} />
						<View testID="confirmed" {...probe.shownProps("confirmed")} />
						{probe.element}
					</>
				);
			};
			let tree!: import("react-test-renderer").ReactTestRenderer;
			isolatedAct(() => {
				tree = Renderer.create(<Probe />);
			});
			for (const id of ["confirming", "confirming", "confirmed"]) {
				isolatedAct(() => tree.root.findAllByProps({ testID: id })[0].props.onLayout?.(layout(width)));
			}
			const [found] = tree.root.findAllByProps({ testID: `${TEST_ID}-confirmation-history` });
			result = found ? String(found.props.children) : null;
			isolatedAct(() => tree.unmount());
		});
		if (before === undefined) delete process.env.EXPO_PUBLIC_E2E_TUTORIAL_HOOK;
		else process.env.EXPO_PUBLIC_E2E_TUTORIAL_HOOK = before;
		return result;
	};

	it("描画された順に、重複なく記録する", () => {
		expect(historyOf("1", 16)).toBe("confirming>confirmed");
	});

	it("寸法を持たない表示は記録しない", () => {
		expect(historyOf("1", 0)).toBe("-");
	});

	it("E2E ビルドでなければ、何も描画しない", () => {
		expect(historyOf(undefined, 16)).toBeNull();
	});
});
