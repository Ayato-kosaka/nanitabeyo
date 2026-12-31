import { StyleSheet } from "react-native";

/** 影の値を、指定した OS で読み込む */
const load = (os: "web" | "ios" | "android") => {
	let elevation!: typeof import("./Elevation");
	jest.isolateModules(() => {
		jest.requireActual<typeof import("react-native")>("react-native").Platform.OS = os;
		elevation = require("./Elevation");
	});
	return StyleSheet.flatten(elevation.mediaIconShadow);
};

describe("写真の上の白いアイコンの影", () => {
	it("web では、枠の四角ではなくアイコンの形に付ける（shadow* は box-shadow に変わり、四角い枠に見える）", () => {
		const style = load("web");
		expect(Object.keys(style)).toEqual(["filter"]);
		expect(style.filter).toMatch(/^drop-shadow\(/);
	});

	it.each(["ios", "android"] as const)("%s では、端末の影を使う。elevation は四角い影になるため付けない", (os) => {
		const style = load(os);
		expect(style).toMatchObject({ shadowOpacity: 0.6, shadowRadius: 2 });
		expect(style).not.toHaveProperty("elevation");
		expect(style).not.toHaveProperty("filter");
	});
});
