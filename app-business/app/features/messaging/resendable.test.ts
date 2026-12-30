import { describe, expect, it } from "vitest";
import { isSendable, nextStepOf, resendKindOf } from "./resendable";

describe("通知の再送信", () => {
	const nowMs = Date.parse("2026-12-24T18:00:00+09:00");
	it("来店前の、承認待ち・確定・取消の予約だけに送信する（API と同じ条件）", () => {
		const startMs = nowMs + 1;
		expect(
			(["requested", "confirmed", "cancelled", "seated", "no_show"] as const).filter((status) =>
				isSendable({ status, startMs }, nowMs),
			),
		).toEqual(["requested", "confirmed", "cancelled"]);
		expect(isSendable({ status: "confirmed", startMs: nowMs }, nowMs)).toBe(false);
	});
	it("未達のときの対応は、実際に操作できるものだけを案内する", () => {
		expect(nextStepOf(true, true)).toBe("failedCallOrFix");
		expect(nextStepOf(true, false)).toBe("failedCall");
		expect(nextStepOf(false, true)).toBe("failedFix");
		expect(nextStepOf(false, false)).toBe("failedNone");
	});
	it("種類を指定するのは、予約の状態から決まらない来店前の確認だけ", () => {
		expect(resendKindOf("reminder")).toEqual({ kind: "reminder" });
		expect(resendKindOf("changed")).toEqual({});
	});
});
