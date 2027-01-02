/**
 * #2405 重複した予約を 1 件に統合したときの、取り消した側の予約の記録（正本）。
 *
 * 【設計】どの予約を残したかを、キャンセルの理由の後ろに付けて残す。統合の後に、画面を開いたままの担当者や、切れていた
 * 端末が変更を保存したときに、残した予約を案内するため（merge.ts）。復元すると、理由と一緒に消える。
 */
import type { Reservation } from "./types";

const MERGED_REASON = "merged_duplicate";

/** 統合して取り消した予約に残す、キャンセルの理由 */
export const mergedReason = (kept: Pick<Reservation, "id" | "code">): string =>
	[MERGED_REASON, kept.id, kept.code].join(":");

/** 統合して取り消した予約なら、残した予約の ID と予約番号。ID を残していない古い記録では null */
export function readMerged(cancelReason: string | null): { id: string | null; code: string | null } | null {
	const [reason, id, code] = (cancelReason ?? "").split(":");
	return reason === MERGED_REASON ? { id: id ?? null, code: code ?? null } : null;
}
