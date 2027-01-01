import { shownIndexOf, withoutDeleted } from "./shownPosts";

it("除くものが無ければ、同じ配列を返す", () => {
	const pinned = ["a", "b"];
	expect(withoutDeleted(pinned, () => false)).toBe(pinned);
	expect(withoutDeleted(pinned, (id) => id === "a")).toEqual(["b"]);
});

it.each([
	["表示中のものが残っていれば、そのもの", 1, ["b", "c"], 0],
	["表示中のものが消えたら、次のもの", 1, ["a", "c"], 1],
	["次も消えていれば、その次のもの", 0, ["c"], 0],
	["後ろに何も無ければ、最後のもの", 2, ["a", "b"], 1],
	["何も残らなければ 0", 1, [], 0],
])("%s", (_name, position, shown, expected) => {
	expect(shownIndexOf(["a", "b", "c"], position, shown)).toBe(expected);
});
