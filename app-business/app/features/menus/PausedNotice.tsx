import type { ServingSlot } from "@shared/domain/menu";
import { useT } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { LinkButton, Notice } from "../../ui";
import { menuMessages } from "./messages";

/** 店舗がランチまたはディナーのメニュー全体の提供を停止している間、料理の一覧と編集の上部に示す案内 */
export function PausedNotice({ pausedSlots }: { pausedSlots: readonly ServingSlot[] }) {
	const t = useT(menuMessages);
	const { store, can } = useStore();
	if (pausedSlots.length === 0) return null;
	const key = pausedSlots.length === 2 ? "both" : pausedSlots[0];
	return (
		<Notice
			tone="warn"
			title={t(`pausedTitle_${key}`)}
			action={can("store:publish") && <LinkButton to={`/app/${store.id}/page`}>{t("pausedOpen")}</LinkButton>}>
			{t(`pausedBody_${key}`)}
		</Notice>
	);
}
