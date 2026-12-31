// 料理カテゴリの検索と地点の検索が、同じ `Section` に載り、同じ余白から始まることを固定する（#1130）。
// 端末の安全領域の見え方は、ここでは確認できない（エミュレータの試験が担当する）。
import React, { act } from "react";
import TestRenderer, { type ReactTestInstance } from "react-test-renderer";

jest.mock("@/lib/i18n", () => ({ __esModule: true, default: { t: (key: string) => key, locale: "ja-JP" } }));
jest.mock("@/components/DishCategoryAutocomplete", () => ({ DishCategoryAutocomplete: () => null }));
jest.mock("@/components/LocationAutocomplete", () => ({ LocationAutocomplete: () => null }));

// ⚠️ ここで差し替えるのは見本（LocationSearchForm）が「依存するフック」だけ。
// LocationSearchForm 本体は実物のまま描画すること。モックするとこの suite の主眼である
// 「両フォームの余白の突き合わせ」が何も検証しなくなる。
//
// #1133 で LocationSearchForm が useLocationField 経由になり、
// useLocationSearch → useAPICall → useLogger → logQueue → lib/supabase が芋づるで読み込まれ、
// `createClient` が env 無しでモジュール評価時に throw する（suite ごと起動不能になる）。
// 同じ回避を features/profile/components/LocationSearchForm.test.tsx が既に行っている。
jest.mock("@/hooks/useLogger", () => ({ useLogger: () => ({ logFrontendEvent: jest.fn() }) }));
jest.mock("@/hooks/useLocationSearch", () => ({
	useLocationSearch: () => ({
		getCurrentLocation: jest.fn(),
		suggestions: [],
		status: "idle",
		searchLocations: jest.fn(),
		clearSuggestions: jest.fn(),
	}),
}));
// useSnackbar は Provider 外だと throw するので、描画できるよう最小の実装を与える
jest.mock("@/contexts/SnackbarProvider", () => ({ useSnackbar: () => ({ showSnackbar: jest.fn() }) }));
jest.mock("@/hooks/useHaptics", () => ({ useHaptics: () => ({ lightImpact: jest.fn() }) }));
jest.mock("@/features/search/hooks/useRecentLocations", () => ({
	useRecentLocations: () => ({
		recentLocations: [],
		isLoading: false,
		addRecentLocation: jest.fn(),
		clearRecentLocations: jest.fn(),
	}),
}));

import { Section } from "@/components/Section";
import { DishCategorySearchForm } from "./DishCategorySearchForm";
import { LocationSearchForm } from "@/features/profile/components/LocationSearchForm";

// React 19 では初期描画がスケジューラのタスクへ回されるため、act() で包む必要がある
// （包まないと描画が「テスト終了後」に走り、モジュールが破棄済みで落ちる）。ReviewForm.test.tsx と同じ理由。
const render = (element: React.ReactElement): TestRenderer.ReactTestRenderer => {
	let renderer!: TestRenderer.ReactTestRenderer;
	act(() => {
		renderer = TestRenderer.create(element);
	});
	return renderer;
};

/** style（配列 / 入れ子）を素朴に 1 枚のオブジェクトへ潰す */
const flattenStyle = (style: unknown): Record<string, unknown> => {
	if (Array.isArray(style)) return Object.assign({}, ...style.map(flattenStyle));
	if (style && typeof style === "object") return style as Record<string, unknown>;
	return {};
};

/** `Section` が中身へ与える余白 */
const sectionPaddingOf = (root: ReactTestInstance): { paddingHorizontal: unknown; paddingVertical: unknown } => {
	const host = root.findByType(Section).findAll((node) => typeof node.type === "string")[0];
	const { paddingHorizontal, paddingVertical } = flattenStyle(host.props.style);
	return { paddingHorizontal, paddingVertical };
};

describe("#1130 料理カテゴリ検索の余白が地点の検索と一致する", () => {
	it("最外殻が Section になっている（素の View だと落ちる）", () => {
		const renderer = render(<DishCategorySearchForm onSuggestionSelect={jest.fn()} />);

		expect(renderer.root.findAllByType(Section)).toHaveLength(1);
	});

	it("地点の検索と同じく見出しを持つ", () => {
		const renderer = render(<DishCategorySearchForm onSuggestionSelect={jest.fn()} />);

		// i18n はキーをそのまま返すモックなので、見出しに使うキーを直接確認できる
		const titles = renderer.root.findAll(
			(node) => typeof node.type === "string" && node.props?.children === "Map.actions.selectDishCategory",
		);
		expect(titles).not.toHaveLength(0);
	});

	it("余白が地点の検索と一致する", () => {
		const target = render(<DishCategorySearchForm onSuggestionSelect={jest.fn()} />);
		const reference = render(<LocationSearchForm onSubmit={jest.fn()} onCancel={jest.fn()} />);

		const padding = sectionPaddingOf(target.root);

		expect(padding).toEqual(sectionPaddingOf(reference.root));
		expect(padding).toEqual({ paddingHorizontal: 16, paddingVertical: 16 });
	});
});
