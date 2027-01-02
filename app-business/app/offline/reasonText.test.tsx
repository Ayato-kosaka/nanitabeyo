import { renderHook } from "@testing-library/react";
import { expect, it } from "vitest";
import { demoLedger } from "./demo/seed";
import { useReasonText } from "./reasonText";

it("席の移動の確認を求めるときは、移すお客様のお名前と時刻を伝える", () => {
	const { result } = renderHook(() => useReasonText());
	const state = demoLedger("standard", { serviceDate: "2026-12-24", nowMs: Date.parse("2026-12-24T08:00:00Z") });
	const { id: reservationId, startMs, partySize } = Object.values(state.reservations).find((row) => row.guestName)!;
	const moveProposal = { tableIds: ["x"], moves: [{ reservationId, startMs, partySize, from: ["x"], to: ["y"] }] };
	const text = result.current({ code: "moves_unconfirmed", details: { moveProposal } }, state);
	expect(text).toMatch(/様（\d+:\d\d）の席を移すと受けられます/);
});

it("グルメサイトの予約は、店舗の判断で進められる変更と、できない操作とで、伝える内容を分ける", () => {
	const { result } = renderHook(() => useReasonText());
	const textOf = (canOverride?: boolean) =>
		result.current({ code: "media_owned", details: {}, ...(canOverride === undefined ? {} : { canOverride }) }, null);
	expect(textOf(false)).toContain("この操作はできません");
	// 変更したあとの注意と、変更する前の確認
	expect(textOf()).toBe("グルメサイトの予約内容には反映されません");
	expect(textOf(true)).toBe("グルメサイトの予約内容には反映されません");
});

it("統合でキャンセルした予約の変更を断るときは、残した予約を伝える。別の日の予約は、予約番号で伝える（#2405）", () => {
	const { result } = renderHook(() => useReasonText());
	const state = demoLedger("standard", { serviceDate: "2026-12-24", nowMs: Date.parse("2026-12-24T08:00:00Z") });
	const kept = Object.values(state.reservations).find((row) => row.guestName)!;
	const textOf = (ids: readonly string[], code: string | null) =>
		result.current({ code: "merged_away", details: { reservationIds: ids, code } }, state);
	expect(textOf([kept.id], kept.code)).toMatch(/統合で残した.+様（\d+:\d\d）を開いて変更してください/);
	expect(textOf(["other-day"], "AB12")).toContain("統合で残した予約（予約番号 AB12）を開いて変更してください");
});
