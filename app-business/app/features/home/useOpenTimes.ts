import type { LedgerState } from "@shared/domain/ledger/types";
import { useMemo } from "react";
import { emptyDraft } from "../ledger/booking/draft";
import { queryOf } from "../ledger/booking/placement";
import { useComputed } from "../ledger/compute/useComputed";
import type { TaskArgs } from "../ledger/compute/tasks";
import { openTimesOf, type OpenTimes } from "./today";

/** 電話で最も多く受ける人数。予約の登録の画面の初期値と同じ */
export const USUAL_PARTY = 2;

/**
 * これから 2 名の予約を受けられる時刻。
 *
 * 【設計】空いている卓の数からは計算しない。滞在時間を通して使える卓が無ければ、空卓があっても受けられない。
 * 予約の登録の画面と同じ条件・同じ計算を使い、2 つの画面で答えが違わないようにする。
 * 計算が終わるまでは undefined を返す（表示する側が、行の高さを先に確保する）。
 */
export function useOpenTimes(state: LedgerState | null, nowMs: number): OpenTimes | null | undefined {
	const args = useMemo(
		(): TaskArgs<"slots"> => [queryOf(emptyDraft({ partySize: USUAL_PARTY, minute: 0, tableId: null }), nowMs)],
		[nowMs],
	);
	const { answer } = useComputed("slots", state, args);
	return useMemo(
		() => (!state ? null : answer ? openTimesOf(answer.result.slots, nowMs) : undefined),
		[state, answer, nowMs],
	);
}
