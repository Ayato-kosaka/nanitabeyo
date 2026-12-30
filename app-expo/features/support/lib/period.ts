import type { Support } from "@shared/contracts/supports";
import { rewardDaysLeft } from "@/features/rewards/lib/format";

const DAY_MS = 86_400_000;

/**
 * settling は、期間が終わってから、分配か返金が決まるまでの間。
 * 応答は running のままなので、画面で期間の終わりを見て分ける。
 */
export type SupportPhase = "running" | "settling" | "distributed" | "refunded";

export const supportPhase = (
	{ status, endsMs }: Pick<Support, "status" | "endsMs">,
	nowMs = Date.now(),
): SupportPhase => (status === "running" && endsMs <= nowMs ? "settling" : status);

/** 集計の日数。初日と最終日を含む */
export const supportDays = ({ startsOn, endsOn }: Pick<Support, "startsOn" | "endsOn">): number =>
	Math.round((Date.parse(endsOn) - Date.parse(startsOn)) / DAY_MS) + 1;

/** 応援からこれまでに数えた日数。初日は 1、期間の終了後は集計の日数 */
export function countedDays(support: Pick<Support, "startsOn" | "endsOn" | "endsMs">, nowMs = Date.now()): number {
	const days = supportDays(support);
	return support.endsMs <= nowMs ? days : Math.max(1, days - rewardDaysLeft(support, nowMs));
}
