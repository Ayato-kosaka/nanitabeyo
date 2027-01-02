/**
 * #2405 重複した予約を 1 件に統合したときの、取り消した側の予約の記録（正本）。
 *
 * 【設計】どの予約を残したかを、キャンセルの理由の後ろに付けて残す。統合の後に、画面を開いたままの担当者や、切れていた
 * 端末が変更を保存したときに、残した予約を案内するため（merge.ts）。復元すると、理由と一緒に消える。
 */
import type { LedgerState, Reservation } from "./types";

const MERGED_REASON = "merged_duplicate";

/** 統合して取り消した予約に残す、キャンセルの理由 */
export const mergedReason = (kept: Pick<Reservation, "id" | "code">): string =>
	[MERGED_REASON, kept.id, kept.code].join(":");

type Kept = { id: string | null; code: string | null };

/** 統合して取り消した予約なら、残した予約の ID と予約番号。ID を残していない古い記録では null */
export function readMerged(cancelReason: string | null): Kept | null {
	const [reason, id, code] = (cancelReason ?? "").split(":");
	return reason === MERGED_REASON ? { id: id ?? null, code: code ?? null } : null;
}

const mergedInto = (r: Reservation): Kept | null => (r.status === "cancelled" ? readMerged(r.cancelReason) : null);

/**
 * 統合して取り消した予約が、いま案内する予約。残した予約も、後で別の予約に統合していることがあるため、最後までたどる。
 * 統合と「元に戻す」を繰り返すと、2 件が互いを残した予約として指すことがある。同じ予約に戻ったら、そこで止める
 */
export function keptOf(state: LedgerState, r: Reservation): Kept | null {
	let kept = mergedInto(r);
	const seen = new Set([r.id]);
	while (kept?.id && !seen.has(kept.id)) {
		seen.add(kept.id);
		const next = state.reservations[kept.id];
		const further = next ? mergedInto(next) : null;
		if (!further || (further.id !== null && seen.has(further.id))) break;
		kept = further;
	}
	return kept;
}
