import type { OutcomeKind, PostReward, PostRewardState, RewardOffer } from "@shared/contracts/rewards";
import { useMemo } from "react";
import { bookingFormat, formatOf } from "@/features/booking/lib/format";
import { useLocale } from "@/hooks/useLocale";
import i18n from "@/lib/i18n";

const DAY_MS = 86_400_000;
type Ending = Pick<RewardOffer, "endsMs">;

/** 期間中の報酬か。応答に報酬の項目や額が無い場合も、報酬なしとして扱う */
export const isRewardOpen = (reward: RewardOffer | null | undefined, nowMs = Date.now()): reward is RewardOffer =>
	!!reward && Number.isFinite(reward.totalMinor) && reward.endsMs > nowMs;

/** 残りの日数。最後の日は «残り1日» */
export const rewardDaysLeft = ({ endsMs }: Ending, nowMs = Date.now()): number =>
	Math.max(1, Math.ceil((endsMs - nowMs) / DAY_MS));

/** 2027-01 の前後の月 */
export function shiftMonth(month: string, offset: number): string {
	const [year, index] = month.split("-").map(Number);
	return new Date(Date.UTC(year!, index! - 1 + offset, 1)).toISOString().slice(0, 7);
}
/** 今月。振込と集計の日付は日本時間なので、海外の端末でも日本の月で数える */
export const currentMonth = (nowMs = Date.now()): string => new Date(nowMs + 9 * 3_600_000).toISOString().slice(0, 7);

/** 1 万分の 1 の割合を、% の数にする */
export const percentOf = (rateBp: number): number => rateBp / 100;
/** 地図を開いた人 / 予約した人 / 来店した人 */
export const outcomeName = (kind: OutcomeKind): string => i18n.t(`Rewards.kind_${kind}`);

export type RewardFormat = {
	/** 1,234円 */
	money: (amountMinor: number, currency: string) => string;
	/** 1,234円 */
	amount: (reward: RewardOffer) => string;
	/** «報酬の合計» と «1,234円» の 2 行。料理の写真の下に出すため、料理の値段とも、1 件の投稿で受け取る額とも読まれない書き方にする */
	pin: (reward: RewardOffer) => string;
	/** «報酬の合計» と «1,234円・残り12日» の行。幅の狭い、地図のシートのタイルだけで使う */
	tile: (reward: RewardOffer) => string[];
	/** 合計 1,234円を投稿した人で分配。1 件の投稿で全額を受け取れると読まれない書き方 */
	split: (reward: RewardOffer) => string;
	/** 応援 1,234円 */
	support: (amountMinor: number, currency: string) => string;
	/** 残り12日 */
	left: (reward: Ending) => string;
	/** 報酬の合計 1,234円・残り12日。店舗詳細の 1 行。押すと `summary` で分け方を示す */
	headline: (reward: RewardOffer) => string;
	/** 報酬 1,234円を投稿した人で分配。«報酬の対象» と並べずに、1 行だけで出す場所で使う */
	rewardSplit: (reward: RewardOffer) => string;
	/** 合計 1,234円を投稿した人で分配・残り12日 */
	summary: (reward: RewardOffer) => string;
	/** 応援 1,234円・残り12日 など、額と状態を 1 行にする */
	join: (first: string, second: string) => string;
	/** 見込み・残り12日 / 確定 / 振込済み */
	state: (post: Pick<PostReward, "state" | "endsMs">) => string;
	/** 見込み / 確定 / 振込済み */
	stateLabel: (state: PostRewardState) => string;
	/** 1月15日(金) */
	date: (date: string) => string;
	/** 2026年12月15日 */
	fullDate: (date: string) => string;
	/** 2027年1月 */
	month: (month: string) => string;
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
	const pin = (reward: RewardOffer) => i18n.t("Rewards.pin", { amount: amount(reward) });
	const split = (reward: RewardOffer) => i18n.t("Rewards.split", { amount: amount(reward) });
	const left = (reward: Ending) => {
		const n = rewardDaysLeft(reward);
		return n === 1 ? i18n.t("Rewards.dayLeft") : i18n.t("Rewards.daysLeft", { n });
	};
	const join = (first: string, second: string) => i18n.t("Rewards.summary", { total: first, left: second });
	const stateLabel = (state: PostRewardState) => i18n.t(`Rewards.state_${state}`);
	return {
		money,
		amount,
		pin,
		tile: (reward) => join(pin(reward), left(reward)).split("\n"),
		split,
		support: (amountMinor, currency) => i18n.t("Rewards.supportAmount", { amount: money(amountMinor, currency) }),
		left,
		headline: (reward) => join(i18n.t("Rewards.total", { amount: amount(reward) }), left(reward)),
		rewardSplit: (reward) => i18n.t("Rewards.rewardSplit", { amount: amount(reward) }),
		summary: (reward) => join(split(reward), left(reward)),
		join,
		state: (post) => (post.state === "running" ? join(stateLabel("running"), left(post)) : stateLabel(post.state)),
		stateLabel,
		date: booking.date,
		fullDate: (date) => formatOf(date, locale, { year: "numeric", month: "long", day: "numeric" }, date),
		month: (month) => formatOf(`${month}-01`, locale, { year: "numeric", month: "long" }, month),
	};
}

export function useRewardFormat(): RewardFormat {
	const { locale } = useLocale();
	return useMemo(() => rewardFormat(locale), [locale]);
}
