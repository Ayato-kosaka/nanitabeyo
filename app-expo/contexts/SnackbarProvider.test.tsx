import React, { act } from "react";
import { StyleSheet } from "react-native";
import TestRenderer from "react-test-renderer";
import { SnackbarProvider, useSnackbar } from "./SnackbarProvider";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

jest.mock("react-native-paper", () => ({ Snackbar: "Snackbar" }));
jest.mock("react-native-screens", () => ({
	FullWindowOverlay: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock("react-native-safe-area-context", () => ({
	useSafeAreaInsets: () => ({ top: 0, bottom: 20, left: 0, right: 0 }),
}));

let snackbar: ReturnType<typeof useSnackbar>;
function Probe() {
	snackbar = useSnackbar();
	return null;
}

it("下部に操作を固定した画面だけ、操作の上に出す。ほかの画面の位置は変えない", async () => {
	let tree!: TestRenderer.ReactTestRenderer;
	await act(async () => {
		tree = TestRenderer.create(
			<SnackbarProvider>
				<Probe />
			</SnackbarProvider>,
		);
	});
	const bottomOf = async (...input: Parameters<typeof snackbar.showSnackbar>) => {
		await act(async () => snackbar.showSnackbar(...input));
		const [shown] = tree.root.findAll((node) => node.props.testID === "global-snackbar");
		return StyleSheet.flatten(shown!.props.style).bottom;
	};
	expect(await bottomOf("知らせ")).toBe(60);
	expect(await bottomOf("知らせ", { isAboveBottomAction: true })).toBe(103);
	expect(await bottomOf("知らせ")).toBe(60);
	await act(async () => tree.unmount());
});
