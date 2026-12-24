import type { LedgerActor } from "@shared/domain/ledger/types";
import { useCallback, useEffect, useRef } from "react";
import { useStore } from "../../../lib/store";

/** 共用端末では、書く前にスタッフを選んでもらう。選ばずに閉じたら null */
export function useNoteAuthor(): () => Promise<LedgerActor | null> {
	const { actor, requireOperator } = useStore();
	const latest = useRef(actor);
	useEffect(() => {
		latest.current = actor;
	}, [actor]);
	return useCallback(async () => ((await requireOperator()) ? latest.current : null), [requireOperator]);
}
