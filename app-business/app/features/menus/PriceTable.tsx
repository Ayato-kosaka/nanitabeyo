import type { MenuDetail } from "@shared/contracts/menus";
import { groupItems, type MenuItem } from "@shared/domain/menu";
import { useState } from "react";
import { useT } from "../../lib/i18n";
import { Button, SaveBar } from "../../ui";
import { AmountInput } from "./AmountInput";
import type { useMenuEditor } from "./api";
import { menuMessages } from "./messages";

/** 値段だけを上から続けて打つ。値上げの日に、1 品ずつ開いて閉じてを 100 回させない */
export function PriceTable({
	detail,
	items,
	editor,
	onDone,
}: {
	detail: MenuDetail;
	items: readonly MenuItem[];
	editor: ReturnType<typeof useMenuEditor>;
	onDone: () => void;
}) {
	const t = useT(menuMessages);
	const [prices, setPrices] = useState<ReadonlyMap<string, number | null>>(new Map());
	const edits = detail.items.flatMap((item) => {
		const priceAmount = prices.get(item.id);
		return priceAmount === undefined || priceAmount === item.priceAmount ? [] : [{ item, set: { priceAmount } }];
	});
	const save = async () => {
		const result = await editor.saveItems(edits, t("pricesSaved", { n: edits.length }));
		if (result.ok) onDone();
	};
	return (
		<>
			<div className="flex flex-wrap items-center justify-between gap-3">
				<p className="text-body text-ink-3">{t("pricesHint")}</p>
				<Button disabledReason={edits.length > 0 ? t("pricesUnsaved") : null} onClick={onDone}>
					{t("pricesDone")}
				</Button>
			</div>
			{groupItems(detail.sections, items).map(
				(group) =>
					group.items.length > 0 && (
						<section key={group.section?.id ?? "none"} className="pb-6">
							{group.section && <h2 className="pb-1 text-section font-bold">{group.section.name}</h2>}
							<ul className="divide-y divide-line border-y border-line">
								{group.items.map((item) => (
									<li key={item.id} className="flex items-center justify-between gap-3 py-1.5">
										<span className="min-w-0 flex-1 text-body font-semibold">{item.name}</span>
										<AmountInput
											aria-label={`${item.name} ${t("price")}`}
											unit={t("yen")}
											className="w-36 shrink-0"
											placeholder={item.priceNote ?? undefined}
											value={prices.has(item.id) ? (prices.get(item.id) ?? null) : item.priceAmount}
											onChange={(price) => setPrices(new Map(prices).set(item.id, price))}
										/>
									</li>
								))}
							</ul>
						</section>
					),
			)}
			<SaveBar
				isDirty={edits.length > 0}
				isSaving={editor.isBusy}
				onSave={() => void save()}
				onDiscard={() => setPrices(new Map())}
			/>
		</>
	);
}
