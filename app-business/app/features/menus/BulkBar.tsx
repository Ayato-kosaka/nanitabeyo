import type { MenuItemChange } from "@shared/contracts/menus";
import { MENU_LABELS, STOCK_STATES, type MenuItem, type MenuSection } from "@shared/domain/menu";
import { ChevronUp, X } from "lucide-react";
import { useState } from "react";
import { useT } from "../../lib/i18n";
import { Button, ConfirmDialog, Dialog, IconButton, Menu } from "../../ui";
import { ActionBar } from "./ActionBar";
import type { MenuEditor } from "./api";
import { listMessages } from "./listMessages";
import { menuMessages } from "./messages";
import { PeriodDialog } from "./PeriodDialog";
import { PriceChangeDialog } from "./PriceChangeDialog";
import { SLOT_CHOICES, SLOT_KEYS } from "./slots";

/** 選択した料理の一括の操作。どの操作も、直後の «元に戻す» で変更前の状態に戻せる */
export function BulkBar({
	items,
	sections,
	serviceDate,
	editor,
	onClear,
	onDone,
	onShowUncategorized,
}: {
	items: readonly MenuItem[];
	sections: readonly MenuSection[];
	serviceDate: string;
	editor: MenuEditor;
	/** 選択を解除する */
	onClear: () => void;
	/** 操作が完了した */
	onDone: () => void;
	onShowUncategorized: () => void;
}) {
	const t = useT(listMessages);
	const common = useT(menuMessages);
	const [dialog, setDialog] = useState<"price" | "period" | "publish" | null>(null);
	const apply = (
		setOf: (item: MenuItem) => MenuItemChange,
		message = t("bulkDone", { n: items.length }),
		targets = items,
	) =>
		void editor
			.saveItems(
				targets.map((item) => ({ item, set: setOf(item) })),
				message,
			)
			.then((result) => result.ok && onDone());
	/** 料理の種類が未確定の料理は公開できない。対象から除き、除いた数を確認で示す */
	const ready = items.filter((item) => item.dishCategory !== null);
	const skipped = items.length - ready.length;
	const publish = () => apply(() => ({ isPublished: true }), t("bulkPublished", { n: ready.length }), ready);
	return (
		<ActionBar
			role="region"
			aria-label={t("selected", { n: items.length })}
			className="flex-col items-stretch gap-2 xl:flex-row xl:items-center">
			<div className="flex items-center gap-1 xl:mr-auto">
				<p aria-live="polite" className="text-body font-semibold whitespace-nowrap">
					{t("selected", { n: items.length })}
				</p>
				<IconButton label={t("selectNone")} onClick={onClear}>
					<X aria-hidden className="size-5" />
				</IconButton>
			</div>
			{items.length > 0 && (
				<div className="-mx-4 flex gap-2 overflow-x-auto px-4 [scrollbar-width:none] md:mx-0 md:px-0">
					<Button isBusy={editor.isBusy} onClick={() => (skipped > 0 ? setDialog("publish") : publish())}>
						{t("bulkPublish")}
					</Button>
					<Button
						isBusy={editor.isBusy}
						onClick={() => apply(() => ({ isPublished: false }), t("bulkUnpublished", { n: items.length }))}>
						{t("bulkUnpublish")}
					</Button>
					<Button onClick={() => setDialog("period")}>{t("bulkPeriod")}</Button>
					<Button onClick={() => setDialog("price")}>{t("bulkPrice")}</Button>
					<Menu
						label={t("bulkSection")}
						side="top"
						align="end"
						trigger={<Button icon={<ChevronUp aria-hidden className="size-4" />}>{t("bulkSection")}</Button>}
						groups={[
							{
								heading: t("bulkSection"),
								items: [{ id: null, name: t("noSection") }, ...sections].map((section) => ({
									key: section.id ?? "none",
									label: section.name,
									onSelect: () => apply(() => ({ sectionId: section.id })),
								})),
							},
						]}
					/>
					<Menu
						label={t("bulkStock")}
						side="top"
						align="end"
						trigger={<Button icon={<ChevronUp aria-hidden className="size-4" />}>{t("bulkStock")}</Button>}
						groups={[
							{
								items: STOCK_STATES.map((state) => ({
									key: state,
									label: state === "available" ? t("stockAvailable") : common(`stock_${state}`),
									onSelect: () => {
										void editor.setStock(items, state);
										onDone();
									},
								})),
							},
						]}
					/>
					<Menu
						label={t("bulkMore")}
						side="top"
						align="end"
						trigger={<Button icon={<ChevronUp aria-hidden className="size-4" />}>{t("bulkMore")}</Button>}
						groups={[
							{
								heading: t("bulkSlots"),
								items: SLOT_KEYS.map((slot) => ({
									key: slot,
									label: common(`slot_${slot}`),
									onSelect: () => apply(() => ({ servingSlots: [...SLOT_CHOICES[slot]] })),
								})),
							},
							{
								heading: common("labels"),
								items: MENU_LABELS.map((label) => {
									const isOn = items.every((item) => item.labels.includes(label));
									return {
										key: label,
										label: t(isOn ? "bulkLabelOff" : "bulkLabelOn", { label: common(`label_${label}`) }),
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
								heading: common("priceTax"),
								items: [true, false].map((priceIncludesTax) => ({
									key: String(priceIncludesTax),
									label: t(priceIncludesTax ? "bulkTaxIn" : "bulkTaxOut"),
									description: t("bulkTaxHint"),
									onSelect: () => apply(() => ({ priceIncludesTax })),
								})),
							},
						]}
					/>
					<Button
						className="!text-danger"
						isBusy={editor.isBusy}
						onClick={() => apply(() => ({ isDeleted: true }), t("bulkRemoved", { n: items.length }))}>
						{t("bulkDelete")}
					</Button>
				</div>
			)}
			{dialog === "price" && (
				<PriceChangeDialog items={items} onClose={() => setDialog(null)} onApply={(setOf) => apply(setOf)} />
			)}
			{dialog === "period" && (
				<PeriodDialog
					items={items}
					today={serviceDate}
					onClose={() => setDialog(null)}
					onApply={(period) => apply(() => period, t("periodDone", { n: items.length }))}
				/>
			)}
			{ready.length > 0 ? (
				<ConfirmDialog
					isOpen={dialog === "publish"}
					onClose={() => setDialog(null)}
					onConfirm={() => {
						setDialog(null);
						publish();
					}}
					title={t("publishTitle", { n: ready.length })}
					body={t("publishSkipBody", { skipped, n: ready.length })}
					confirmLabel={t("bulkPublish")}
				/>
			) : (
				<Dialog
					isOpen={dialog === "publish"}
					onClose={() => setDialog(null)}
					title={t("publishNoneTitle")}
					footer={
						<Button
							variant="primary"
							onClick={() => {
								setDialog(null);
								onShowUncategorized();
							}}>
							{t("publishShow")}
						</Button>
					}>
					<p className="text-body">{t("publishNoneBody")}</p>
				</Dialog>
			)}
		</ActionBar>
	);
}
