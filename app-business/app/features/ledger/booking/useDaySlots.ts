import type { LedgerState } from "@shared/domain/ledger/types";
import { useMemo, useState } from "react";
import { useComputed } from "../compute/useComputed";
import type { BookingDraft } from "./draft";
import { keepSlots, queryOf, type AskOptions, type SlotQuery } from "./placement";

type Ready = { state: LedgerState; draft: BookingDraft; nowMs: number };

/**
 * 1 日分の空きを別のスレッドで計算し、計算の終わった条件（台帳・入力内容・時刻）を返す。
 * この条件での placementOf は、計算済みの空きを使うためすぐに終わる。
 * 計算している間は 1 つ前の条件を返し、最初の計算が終わるまでは null。
 */
export function useDaySlots(
	state: LedgerState | null,
	draft: BookingDraft | null,
	nowMs: number,
	options?: AskOptions,
): Ready | null {
	// お名前や時刻の変更では、1 日分の空きは変わらない。条件が同じなら計算し直さない
	const key = draft && JSON.stringify(queryOf(draft, nowMs, options));
	const args = useMemo((): [SlotQuery] => [JSON.parse(key ?? "null")], [key]);
	const { answer, isPending } = useComputed("slots", key ? state : null, args);
	const [settled, setSettled] = useState<Ready | null>(null);
	if (isPending || !answer || !state || !draft) return settled;
	keepSlots(answer.state, answer.args[0] as SlotQuery, answer.result);
	if (settled?.state === state && settled.draft === draft && settled.nowMs === nowMs) return settled;
	const next = { state, draft, nowMs };
	setSettled(next);
	return next;
}
