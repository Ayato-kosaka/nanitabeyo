import { renderHook } from "@testing-library/react";
import { expect, it } from "vitest";
import { useReasonText } from "./reasonText";

it("グルメサイトの予約は、店舗の判断で進められる変更と、できない操作とで、伝える内容を分ける", () => {
	const { result } = renderHook(() => useReasonText());
	const textOf = (canOverride?: boolean) =>
		result.current({ code: "media_owned", details: {}, ...(canOverride === undefined ? {} : { canOverride }) }, null);
	expect(textOf(false)).toContain("この操作はできません");
	// 変更したあとの注意と、変更する前の確認
	expect(textOf()).toBe("グルメサイトの予約内容には反映されません");
	expect(textOf(true)).toBe("グルメサイトの予約内容には反映されません");
});
