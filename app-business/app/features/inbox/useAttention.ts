import type { InboxEntry } from "@shared/contracts/inbox";
import type { LedgerState } from "@shared/domain/ledger/types";
import { useMemo } from "react";
import { useStore } from "../../lib/store";
import { attentionOf, type Attention } from "./attention";
import { useOpenEntries } from "./useInbox";

/** 要対応の一覧と、受信した項目の中身。ほかの日の予約の来店時刻は受付管理の API から読み、期限の順に使う */
export function useAttention(
	state: LedgerState | null,
	nowMs: number,
	isToday: boolean,
): { attention: readonly Attention[]; entries: ReadonlyMap<string, InboxEntry> } {
	const { can } = useStore();
	const entries = useOpenEntries();
	// entries は描画のたびに作り直される。時刻が変わったときだけ数え直す
	const starts = JSON.stringify(
		[...entries.values()].flatMap(({ reservation }) => (reservation ? [[reservation.id, reservation.startMs]] : [])),
	);
	const attention = useMemo(() => {
		if (!state) return [];
		const startOf = new Map<string, number>(JSON.parse(starts) as [string, number][]);
		return attentionOf(state, nowMs, { isToday, canSeat: can("seating:write"), startOf: (id) => startOf.get(id) });
	}, [state, nowMs, isToday, can, starts]);
	return { attention, entries };
}
