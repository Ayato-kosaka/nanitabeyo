import type { StorePage } from "@shared/contracts/stores";
import { SERVING_SLOTS, type ServingSlot } from "@shared/domain/menu";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useT } from "../../../lib/i18n";
import { useStore } from "../../../lib/store";
import { Badge, Button, ConfirmDialog, List, Section, showToast } from "../../../ui";
import { menuKeys } from "../../menus/api";
import { useStoreSend } from "../api";
import { pageMessages } from "./messages";

/**
 * ランチまたはディナーのメニュー全体の提供の停止と再開。貸切や人手の不足で、その時間帯の料理をまとめて表示しない場合に使う。
 * 料理ごとの売り切れと異なり、営業日が変わっても自動では再開しない。登録した料理・価格は変わらない
 */
export function MenuSlots({ page, onError }: { page: StorePage; onError: (text: string | null) => void }) {
	const t = useT(pageMessages);
	const { store, can } = useStore();
	const { send, isBusy } = useStoreSend(store.id);
	const client = useQueryClient();
	const [stopping, setStopping] = useState<ServingSlot | null>(null);
	const setPaused = async (slot: ServingSlot, isPaused: boolean) => {
		onError(null);
		const result = await send("PUT", "/page/slots/visibility", { slot, isPaused });
		setStopping(null);
		if (!result.ok) return onError(result.error);
		// 料理の一覧と編集の画面にも、停止中であることを表示する
		void client.invalidateQueries({ queryKey: menuKeys.catalog(store.id) });
		showToast({ message: t(isPaused ? `slotStopped_${slot}` : `slotResumed_${slot}`) });
	};
	return (
		<Section title={t("slots")} description={t("slotsHint")}>
			<List label={t("slots")}>
				{SERVING_SLOTS.map((slot) => {
					const isPaused = page.pausedSlots.includes(slot);
					return (
						<li key={slot} className="flex min-h-13 flex-wrap items-center gap-x-3 gap-y-1 py-1">
							<span className="text-body font-semibold">{t(`slot_${slot}`)}</span>
							<span className="flex-1">
								<Badge tone={isPaused ? "warn" : "ok"}>{t(isPaused ? "slotPaused" : "slotServed")}</Badge>
							</span>
							{can("store:publish") && (
								<Button
									isBusy={isBusy}
									aria-label={t(isPaused ? `slotResume_${slot}` : `slotStop_${slot}`)}
									onClick={() => (isPaused ? void setPaused(slot, false) : setStopping(slot))}>
									{t(isPaused ? "slotResume" : "slotStop")}
								</Button>
							)}
						</li>
					);
				})}
			</List>
			<ConfirmDialog
				isOpen={stopping !== null}
				onClose={() => setStopping(null)}
				onConfirm={() => stopping && void setPaused(stopping, true)}
				title={stopping ? t(`slotStopTitle_${stopping}`) : ""}
				body={stopping ? t(`slotStopBody_${stopping}`) : ""}
				confirmLabel={t("slotStop")}
				isPlain
				isBusy={isBusy}
			/>
		</Section>
	);
}
