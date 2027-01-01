import type { MenuItem } from "@shared/domain/menu";
import { useState } from "react";
import { useT } from "../../lib/i18n";
import { Button, Dialog, List, RadioList } from "../../ui";
import { listMessages } from "./listMessages";
import { menuMessages } from "./messages";
import { pricesText } from "./text";

const SHOWN = 5;
type Choice = "keep" | "drop";

/**
 * ディナーのみの料理を、まとめてランチにも提供するときの確認。以前のランチの価格が残っている料理は、そのまま変更すると、
 * 店舗が気付かないまま古い価格をお客様に表示する。料理の編集（ServingField）と同じく、店舗が選択するまで変更しない
 */
export function SlotsDialog({
	items,
	onClose,
	onApply,
}: {
	/** ランチの価格の確認が必要な料理 */
	items: readonly MenuItem[];
	onClose: () => void;
	onApply: (choice: Choice) => void;
}) {
	const t = useT(listMessages);
	const common = useT(menuMessages);
	const [choice, setChoice] = useState<Choice | null>(null);
	return (
		<Dialog
			isOpen
			onClose={onClose}
			title={common("lunchQuestion")}
			footer={
				<Button
					variant="primary"
					disabledReason={choice ? null : common("lunchQuestion")}
					onClick={() => {
						if (choice) onApply(choice);
						onClose();
					}}>
					{t("bulkSlotsApply")}
				</Button>
			}>
			<p className="text-body">{t("bulkLunchBody", { n: items.length })}</p>
			<List>
				{items.slice(0, SHOWN).map((item) => (
					<li key={item.id} className="flex flex-wrap items-baseline justify-between gap-x-3 py-1.5 text-body">
						<span className="min-w-0 [overflow-wrap:anywhere]">{item.name}</span>
						<span className="text-note text-ink-2 tabular-nums">
							{pricesText({ ...item, servingSlots: [] }, common)}
						</span>
					</li>
				))}
			</List>
			{items.length > SHOWN && <p className="text-note text-ink-3">{t("priceMore", { n: items.length - SHOWN })}</p>}
			<RadioList
				label={common("lunchQuestion")}
				options={[
					{ value: "keep", label: t("bulkLunchKeep") },
					{ value: "drop", label: t("bulkLunchDrop") },
				]}
				value={choice}
				onChange={setChoice}
			/>
		</Dialog>
	);
}
