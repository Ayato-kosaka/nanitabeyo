import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { useDraft } from "./useDraft";

const start = { revision: "1", name: "灯り", seats: 4 };

describe("画面の中の控え", () => {
	it("直して元に戻すと «保存していない変更» が消える", () => {
		const { result } = renderHook(() => useDraft(start));
		act(() => result.current.set({ seats: 6 }));
		expect(result.current.isDirty).toBe(true);
		act(() => result.current.set({ seats: 4 }));
		expect(result.current.isDirty).toBe(false);
	});
	it("触っていなければ、ほかの人の保存がそのまま届く", () => {
		const { result, rerender } = renderHook(({ saved }) => useDraft(saved), { initialProps: { saved: start } });
		rerender({ saved: { ...start, revision: "2", seats: 8 } });
		expect(result.current.draft).toMatchObject({ revision: "2", seats: 8 });
	});
	it("直している途中に届いても打ちかけは消えず、古い版のまま送る（API が «先に直していました» と断れる）", () => {
		const { result, rerender } = renderHook(({ saved }) => useDraft(saved), { initialProps: { saved: start } });
		act(() => result.current.set({ name: "灯り 本店" }));
		rerender({ saved: { ...start, revision: "2", seats: 8 } });
		expect(result.current.draft).toEqual({ revision: "1", name: "灯り 本店", seats: 4 });
	});
});
