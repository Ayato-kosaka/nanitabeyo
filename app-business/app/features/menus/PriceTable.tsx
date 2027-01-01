import type { MenuCatalog } from "@shared/contracts/menus";
import { groupItems, type MenuItem } from "@shared/domain/menu";
import { useState } from "react";
import { useT } from "../../lib/i18n";
import { Button, SaveBar } from "../../ui";
import { AmountInput } from "./AmountInput";
import type { MenuEditor } from "./api";
import { listMessages } from "./listMessages";
import { menuMessages } from "./messages";
import { Panel } from "./Panel";
import { stopAtInvalidAmount } from "./wholeNumber";

/** 価格だけを上から続けて入力する。価格の改定の日に、料理を 1 品ずつ開かずに済ませる */
export function PriceTable({
	catalog,
	items,
	editor,
	onDone,
}: {
	catalog: MenuCatalog;
	items: readonly MenuItem[];
	editor: MenuEditor;
	onDone: () => void;
}) {
	const t = useT(listMessages);
	const common = useT(menuMessages);
	const [prices, setPrices] = useState<ReadonlyMap<string, number | null>>(new Map());
	/** 登録できない価格を入力したままの料理（AmountInput） */
	const [invalidIds, setInvalidIds] = useState<readonly string[]>([]);
	/** 変更を取り消した回数。欄に残した、登録できない価格の文字も消す */
	const [resetCount, setResetCount] = useState(0);
	const edits = catalog.items.flatMap((item) => {
		const priceAmount = prices.get(item.id);
		return priceAmount === undefined || priceAmount === item.priceAmount ? [] : [{ item, set: { priceAmount } }];
	});
	const isDirty = edits.length > 0 || invalidIds.length > 0;
	const save = async () => {
		if (stopAtInvalidAmount()) return;
		const result = await editor.saveItems(edits, t("pricesSaved", { n: edits.length }));
		if (result.ok) onDone();
	};
	return (
		<>
			<div className="flex flex-wrap items-center justify-between gap-3">
				<p className="text-body text-ink-3">{t("pricesHint")}</p>
				<Button disabledReason={isDirty ? t("pricesUnsaved") : null} onClick={onDone}>
					{t("pricesDone")}
				</Button>
			</div>
			{groupItems(catalog.sections, items).map(
				(group) =>
					group.items.length > 0 && (
						<Panel
							key={group.section?.id ?? "none"}
							title={group.section?.name ?? (catalog.sections.length > 0 ? t("noSection") : undefined)}
							isFlush>
							<ul className="divide-y divide-line">
								{group.items.map((item) => (
									<li key={item.id} className="flex items-center justify-between gap-3 px-[18px] py-1.5 max-md:px-4">
										<span className="min-w-0 flex-1 text-body font-semibold">{item.name}</span>
										<AmountInput
											key={resetCount}
											aria-label={`${item.name} ${common("price")}`}
											unit={common("yen")}
											className="w-36 shrink-0"
											placeholder={item.priceNote ?? undefined}
											value={prices.has(item.id) ? (prices.get(item.id) ?? null) : item.priceAmount}
											onChange={(price, isInvalid) => {
												setPrices(new Map(prices).set(item.id, price));
												setInvalidIds([...invalidIds.filter((id) => id !== item.id), ...(isInvalid ? [item.id] : [])]);
											}}
										/>
									</li>
								))}
							</ul>
						</Panel>
					),
			)}
			<SaveBar
				isDirty={isDirty}
				isSaving={editor.isBusy}
				onSave={() => void save()}
				onDiscard={() => {
					setPrices(new Map());
					setInvalidIds([]);
					setResetCount((count) => count + 1);
				}}
			/>
		</>
	);
}
