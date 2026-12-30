import type { RewardOffer } from "@shared/contracts/rewards";
import { useMemo } from "react";
import { bookingFormat } from "@/features/booking/lib/format";
import { useLocale } from "@/hooks/useLocale";
import i18n from "@/lib/i18n";

const DAY_MS = 86_400_000;

/** 期間中の報酬か。応答に報酬の項目が無い場合も、報酬なしとして扱う */
export const isRewardOpen = (reward: RewardOffer | null | undefined, nowMs = Date.now()): reward is RewardOffer =>
	!!reward && reward.endsMs > nowMs;

/** 残りの日数。最後の日は «残り1日» */
export const rewardDaysLeft = ({ endsMs }: Pick<RewardOffer, "endsMs">, nowMs = Date.now()): number =>
	Math.max(1, Math.ceil((endsMs - nowMs) / DAY_MS));

export type RewardFormat = {
	/** 1,234円 */
	money: (amountMinor: number, currency: string) => string;
	/** 1,234円 */
	amount: (reward: RewardOffer) => string;
	/** 報酬 1,234円。料理の写真の下に出すため、料理の値段と読まれないよう «報酬» を必ず付ける */
	pin: (reward: RewardOffer) => string;
	/** 報酬の合計 1,234円。幅の狭い、地図のシートのタイルで使う */
	total: (reward: RewardOffer) => string;
	/** 残り12日 */
	left: (reward: Pick<RewardOffer, "endsMs">) => string;
	/** 報酬の合計 1,234円・残り12日。店舗詳細の 1 行。押すと `summary` で分け方を示す */
	headline: (reward: RewardOffer) => string;
	/** 合計 1,234円を投稿した人で分配。1 件の投稿で全額を受け取れると読まれない書き方 */
	split: (reward: RewardOffer) => string;
	/** 報酬 1,234円を投稿した人で分配。«報酬の対象» と並べずに、1 行だけで出す場所で使う */
	rewardSplit: (reward: RewardOffer) => string;
	/** 合計 1,234円を投稿した人で分配・残り12日 */
	summary: (reward: RewardOffer) => string;
};

export function rewardFormat(locale: string): RewardFormat {
	const booking = bookingFormat(locale);
	const yen = (amountMinor: number) => {
		try {
			return new Intl.NumberFormat(`${locale}-u-nu-latn`).format(amountMinor);
		} catch {
			return String(amountMinor);
		}
	};
	// 円は、言語ごとの書き方（日本語は «1,234円»）にそろえる。ほかの通貨は予約の金額と同じ形
	const money = (amountMinor: number, currency: string) =>
		currency === "JPY" ? i18n.t("Rewards.yen", { amount: yen(amountMinor) }) : booking.money(amountMinor, currency);
	const amount = ({ totalMinor, currency }: RewardOffer) => money(totalMinor, currency);
	const total = (reward: RewardOffer) => i18n.t("Rewards.total", { amount: amount(reward) });
	const split = (reward: RewardOffer) => i18n.t("Support.split", { amount: amount(reward) });
	const left = (reward: Pick<RewardOffer, "endsMs">) => {
		const n = rewardDaysLeft(reward);
		return n === 1 ? i18n.t("Rewards.dayLeft") : i18n.t("Rewards.daysLeft", { n });
	};
	const join = (first: string, second: string) => i18n.t("Rewards.summary", { total: first, left: second });
	return {
		money,
		amount,
		pin: (reward) => i18n.t("Rewards.pin", { amount: amount(reward) }),
		total,
		left,
		headline: (reward) => join(total(reward), left(reward)),
		split,
		rewardSplit: (reward) => i18n.t("Support.rewardSplit", { amount: amount(reward) }),
		summary: (reward) => join(split(reward), left(reward)),
	};
}

export function useRewardFormat(): RewardFormat {
	const { locale } = useLocale();
	return useMemo(() => rewardFormat(locale), [locale]);
}
