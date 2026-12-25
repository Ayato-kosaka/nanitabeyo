import type { StoreToday } from "@shared/contracts/identity";
import { useT } from "../../lib/i18n";
import { orgMessages } from "./messages";
import { clockOf } from "./when";

/** 店の今日の状態を短い文にする。店を選ぶ画面と、会社の店の一覧で同じ言い方を使う */
export function useTodayText() {
	const t = useT(orgMessages);
	const web = (today: StoreToday, timeZone: string) => {
		if (today.webReception === "on") return t("webOn");
		if (today.webReception === "off") return t("webOff");
		return today.webPausedUntil
			? t("webPausedUntil", { time: clockOf(today.webPausedUntil, timeZone) })
			: t("webPaused");
	};
	const guests = ({ groupCount, coverCount }: StoreToday) =>
		groupCount === 0 ? t("noGroups") : t("groupsCovers", { groups: groupCount, covers: coverCount });
	return {
		web,
		/** 列の見出しが無い所で使う */
		webLine: (today: StoreToday, timeZone: string) => `${t("colWeb")} ${web(today, timeZone)}`,
		guests,
		guestsLine: (today: StoreToday) => (today.groupCount === 0 ? guests(today) : `${t("colToday")} ${guests(today)}`),
		/** 対応が必要なこと。無ければ空。«要対応» の見出しの下では、件数だけを書く */
		attention: (today: StoreToday, { isUnderHeading = false } = {}) =>
			[
				today.openInboxCount > 0 && t(isUnderHeading ? "attentionOnly" : "attentionCount", { n: today.openInboxCount }),
				today.unsentDeviceCount > 0 && t("unsent", { n: today.unsentDeviceCount }),
			].filter((text): text is string => text !== false),
	};
}
