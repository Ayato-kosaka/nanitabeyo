/**
 * #2303 お断りの理由。店舗のスタッフには聞かず、記録した時点の台帳から決める。
 * API と見本の台帳が同じ答えを返すように、ここに 1 つだけ置く。
 */
import { FULL_REASONS } from "../analytics";
import type { RejectReason } from "../availability";
import { toInstant } from "../serviceDate";
import { judgePlacement } from "./select";
import type { LedgerState } from "./types";

/** 日報と分析の «満席によるお断り» に数える理由か */
export const isFullReason = (reason: string) => (FULL_REASONS as readonly string[]).includes(reason);

export function declinedReasonOf(
	state: LedgerState,
	{ minute, partySize }: { minute: number; partySize: number },
	nowMs: number,
): { reason: RejectReason; isFull: boolean } {
	const startMs = toInstant(state.serviceDate, minute, state.timeZone).getTime();
	// 台帳では空きがある（席種やコースのご希望に合わなかった）ときは、«満席» に数える
	const reason = judgePlacement(state, startMs, { nowMs, channel: "staff", partySize }).reason ?? "full";
	return { reason, isFull: isFullReason(reason) };
}
