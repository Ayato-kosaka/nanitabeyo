import type { MenuItemChange } from "@shared/contracts/menus";
import { MENU_LABELS, STOCK_STATES, type MenuItem, type MenuSection } from "@shared/domain/menu";
import { useState } from "react";
import { useT } from "../../lib/i18n";
import { Button, Menu, trackActionBar } from "../../ui";
import type { useMenuEditor } from "./api";
import { menuMessages } from "./messages";
import { PriceChangeDialog } from "./PriceChangeDialog";

/** 選んだ品をまとめて直す帯。どの操作も «元に戻す» で 1 回で戻る */
export function BulkBar({
	items,
	sections,
	editor,
	onDone,
}: {
	items: readonly MenuItem[];
	sections: readonly MenuSection[];
	editor: ReturnType<typeof useMenuEditor>;
	onDone: () => void;
}) {
	const t = useT(menuMessages);
	const [isPricing, setIsPricing] = useState(false);
	const none = items.length === 0;
	const apply = (setOf: (item: MenuItem) => MenuItemChange, message = t("bulkDone", { n: items.length })) =>
		void editor
			.saveItems(
				items.map((item) => ({ item, set: setOf(item) })),
				message,
			)
			.then((result) => result.ok && onDone());
	return (
		<div
			ref={trackActionBar}
			className="fixed inset-x-0 bottom-0 z-30 flex animate-sheet-up flex-wrap items-center gap-2 border-t border-line bg-surface px-gutter py-2.5 shadow-e2 max-md:bottom-[calc(56px+env(safe-area-inset-bottom))] md:left-(--rail-w)">
			<p aria-live="polite" className="flex-1 text-body font-semibold max-md:basis-1/2">
				{t("selected", { n: items.length })}
			</p>
			<Button variant="quiet" className="md:order-last" onClick={onDone}>
				{t("selectDone")}
			</Button>
			{!none && (
				<>
					<Menu
						label={t("bulkStock")}
						side="top"
						trigger={<Button>{t("bulkStock")}</Button>}
						groups={[
							{
								items: STOCK_STATES.map((state) => ({
									key: state,
									label: t(state === "available" ? "putBack" : `stock_${state}`),
									onSelect: () => {
										void editor.setStock(items, state);
										onDone();
									},
								})),
							},
						]}
					/>
					<Button onClick={() => setIsPricing(true)}>{t("bulkPrice")}</Button>
					<Menu
						label={t("bulkMore")}
						side="top"
						align="end"
						trigger={<Button>{t("bulkMore")}</Button>}
						groups={[
							{
								heading: t("bulkSection"),
								items: [{ id: null, name: t("noSection") }, ...sections].map((section) => ({
									key: section.id ?? "none",
									label: section.name,
									onSelect: () => apply(() => ({ sectionId: section.id })),
								})),
							},
							{
								items: [
									{ key: "hide", label: t("bulkHide"), onSelect: () => apply(() => ({ isHidden: true })) },
									{ key: "show", label: t("bulkShow"), onSelect: () => apply(() => ({ isHidden: false })) },
								],
							},
							{
								heading: t("labels"),
								items: MENU_LABELS.map((label) => {
									const isOn = items.every((item) => item.labels.includes(label));
									return {
										key: label,
										label: t(isOn ? "bulkLabelOff" : "bulkLabelOn", { label: t(`label_${label}`) }),
										onSelect: () =>
											apply((item) => ({
												labels: isOn
													? item.labels.filter((value) => value !== label)
													: [...new Set([...item.labels, label])],
											})),
									};
								}),
							},
							{
								heading: t("priceTax"),
								items: [true, false].map((priceIncludesTax) => ({
									key: String(priceIncludesTax),
									label: t(priceIncludesTax ? "bulkTaxIn" : "bulkTaxOut"),
									description: t("bulkTaxHint"),
									onSelect: () => apply(() => ({ priceIncludesTax })),
								})),
							},
							{
								items: [
									{
										key: "delete",
										label: t("bulkDelete"),
										isDanger: true,
										onSelect: () => apply(() => ({ isDeleted: true }), t("bulkRemoved", { n: items.length })),
									},
								],
							},
						]}
					/>
				</>
			)}
			{isPricing && (
				<PriceChangeDialog items={items} onClose={() => setIsPricing(false)} onApply={(setOf) => apply(setOf)} />
			)}
		</div>
	);
}
