import type { RewardOffer } from "@shared/contracts/rewards";
import { useMemo } from "react";
import { bookingFormat } from "@/features/booking/lib/format";
import { useLocale } from "@/hooks/useLocale";
import i18n from "@/lib/i18n";

const DAY_MS = 86_400_000;

export const isRewardOpen = ({ endsMs }: RewardOffer, nowMs = Date.now()): boolean => endsMs > nowMs;

/** 残りの日数。最後の日は «残り1日» */
export const rewardDaysLeft = ({ endsMs }: RewardOffer, nowMs = Date.now()): number =>
	Math.max(1, Math.ceil((endsMs - nowMs) / DAY_MS));

export type RewardFormat = {
	/** 1,234円 */
	amount: (reward: RewardOffer) => string;
	/** 報酬 1,234円。料理の写真の下に出すため、料理の値段と読まれないよう «報酬» を必ず付ける */
	pin: (reward: RewardOffer) => string;
	/** 報酬の合計 1,234円 */
	total: (reward: RewardOffer) => string;
	/** 残り12日 */
	left: (reward: RewardOffer) => string;
	/** 報酬の合計 1,234円・残り12日 */
	summary: (reward: RewardOffer) => string;
};

export function rewardFormat(locale: string): RewardFormat {
	const { money } = bookingFormat(locale);
	const yen = (amountMinor: number) => {
		try {
			return new Intl.NumberFormat(`${locale}-u-nu-latn`).format(amountMinor);
		} catch {
			return String(amountMinor);
		}
	};
	// 円は、言語ごとの書き方（日本語は «1,234円»）にそろえる。ほかの通貨は予約の金額と同じ形
	const amount = ({ totalMinor, currency }: RewardOffer) =>
		currency === "JPY" ? i18n.t("Rewards.yen", { amount: yen(totalMinor) }) : money(totalMinor, currency);
	const total = (reward: RewardOffer) => i18n.t("Rewards.total", { amount: amount(reward) });
	const left = (reward: RewardOffer) => {
		const n = rewardDaysLeft(reward);
		return n === 1 ? i18n.t("Rewards.dayLeft") : i18n.t("Rewards.daysLeft", { n });
	};
	return {
		amount,
		pin: (reward) => i18n.t("Rewards.pin", { amount: amount(reward) }),
		total,
		left,
		summary: (reward) => i18n.t("Rewards.summary", { total: total(reward), left: left(reward) }),
	};
}

export function useRewardFormat(): RewardFormat {
	const { locale } = useLocale();
	return useMemo(() => rewardFormat(locale), [locale]);
}
