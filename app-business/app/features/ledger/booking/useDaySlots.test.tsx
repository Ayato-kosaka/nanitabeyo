import { emptyDemoStore } from "@shared/domain/ledger/demo";
import { act, renderHook, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import * as select from "@shared/domain/ledger/select";
import { emptyDraft, startMsOf, type BookingDraft } from "./draft";
import { daySlots, queryOf } from "./placement";
import { useDaySlots } from "./useDaySlots";

vi.mock("@shared/domain/ledger/select", { spy: true });

it("計算が終わるまで 1 つ前の条件を返し、終わった条件の空きは計算し直さない", async () => {
	const state = emptyDemoStore({ serviceDate: "2026-12-24" });
	const nowMs = startMsOf(state, 18 * 60);
	const first = emptyDraft({ partySize: 2, minute: 19 * 60, tableId: null });
	const { result, rerender } = renderHook(({ draft }: { draft: BookingDraft }) => useDaySlots(state, draft, nowMs), {
		initialProps: { draft: first },
	});
	expect(result.current).toBeNull();
	await waitFor(() => expect(result.current?.draft).toBe(first));

	// お名前だけの変更では、空きは変わらない
	const named = { ...first, name: "見本" };
	rerender({ draft: named });
	expect(result.current?.draft).toBe(named);
	expect(select.slotsOf).toHaveBeenCalledTimes(1);

	const larger = { ...named, partySize: 4 };
	rerender({ draft: larger });
	expect(result.current?.draft).toBe(named);
	await act(() => vi.waitFor(() => expect(select.slotsOf).toHaveBeenCalledTimes(2)));
	await waitFor(() => expect(result.current?.draft).toBe(larger));
	expect(daySlots(state, queryOf(larger, nowMs)).slots.length).toBeGreaterThan(0);
	expect(select.slotsOf).toHaveBeenCalledTimes(2);
});
