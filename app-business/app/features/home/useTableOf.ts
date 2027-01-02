import { tableIdsOf } from "@shared/domain/ledger/select";
import type { LedgerState, Reservation } from "@shared/domain/ledger/types";
import { useCallback, useMemo } from "react";
import { useT } from "../../lib/i18n";
import { unsettledOf, type Attention } from "../inbox/attention";
import { ledgerMessages, tableNames } from "../ledger";
import { homeMessages } from "./messages";

export type TableOf = (row: Reservation) => string;

/**
 * 予約の卓の名称。配席の確認が済んでいない間は、変更される可能性のある卓に «（案）» を付ける。
 * 付けないと、確定した卓と、確定するまでに変わる卓を区別できない。
 */
export function useTableOf(state: LedgerState, nowMs: number, attention: readonly Attention[]): TableOf {
	const t = useT(homeMessages);
	const ledger = useT(ledgerMessages);
	const isDraft = attention.some((one) => one.kinds.includes("freeze_confirm"));
	const drafts = useMemo(
		() => new Set(isDraft ? unsettledOf(state, nowMs).map((row) => row.id) : []),
		[isDraft, state, nowMs],
	);
	return useCallback(
		(row) => {
			const table = tableNames(state, tableIdsOf(state, row.id));
			if (!table) return ledger("unassigned");
			return drafts.has(row.id) ? t("draftTable", { table }) : table;
		},
		[state, drafts, t, ledger],
	);
}
