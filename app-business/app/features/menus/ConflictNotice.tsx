import { ALLERGEN_WORDS } from "@shared/domain/import/allergens";
import { useT } from "../../lib/i18n";
import { formatMinute } from "../../lib/time";
import { Button } from "../../ui";
import type { DraftField, ItemDraft } from "./itemDraft";
import { menuMessages } from "./messages";
import { money } from "./text";

/** ほかの人と同じ所を直した。両方の値を並べ、どちらを残すかを店の人に選んでもらう */
export function ConflictNotice({
	fields,
	theirs,
	mine,
	onKeepTheirs,
	onKeepMine,
}: {
	fields: readonly DraftField[];
	theirs: ItemDraft;
	mine: ItemDraft;
	onKeepTheirs: () => void;
	onKeepMine: () => void;
}) {
	const t = useT(menuMessages);
	const amount = (value: number | null) => (value === null ? t("noPrice") : money(value));
	/** 並べて見せられる値だけ書く。写真や訳は «ほかの項目» とまとめる */
	const shown: Partial<Record<DraftField, { label: string; text: (draft: ItemDraft) => string }>> = {
		name: { label: t("name"), text: (draft) => draft.name },
		price: { label: t("price"), text: (draft) => amount(draft.priceAmount) },
		takeoutPrice: { label: t("takeoutPrice"), text: (draft) => amount(draft.takeoutPriceAmount) },
		deliveryPrice: { label: t("deliveryPrice"), text: (draft) => amount(draft.deliveryPriceAmount) },
		priceTax: {
			label: t("priceTax"),
			text: (draft) => t(draft.priceIncludesTax ? "taxIncluded" : "taxExcluded"),
		},
		priceNote: { label: t("priceNote"), text: (draft) => draft.priceNote || t("blank") },
		description: { label: t("description"), text: (draft) => draft.description || t("blank") },
		allergy: {
			label: t("allergy"),
			text: (draft) =>
				draft.allergenStatus === "listed"
					? [...draft.allergens, ...draft.mayContain]
							.map((code) => ALLERGEN_WORDS.find((word) => word.code === code)?.label ?? code)
							.join("・")
					: t(`allergy_${draft.allergenStatus}`),
		},
		serveTime: {
			label: t("serveTime"),
			text: (draft) =>
				draft.serveFromMinute === null || draft.serveUntilMinute === null
					? t("serveAlways")
					: t("previewServe", {
							from: formatMinute(draft.serveFromMinute),
							until: formatMinute(draft.serveUntilMinute),
						}),
		},
	};
	const rows = fields.flatMap((field) => shown[field] ?? []);
	return (
		<section role="alert" className="flex flex-col gap-3 rounded-m border border-warn-line bg-warn-tint p-3.5">
			<div>
				<p className="text-body font-bold">{t("conflictTitle")}</p>
				<p className="text-note text-ink-2">{t("conflictBody")}</p>
			</div>
			<dl className="flex flex-col gap-2">
				{rows.map((row) => (
					<div key={row.label} className="flex flex-col">
						<dt className="text-note font-semibold">{row.label}</dt>
						<dd className="text-body">
							{t("conflictTheirs")}: {row.text(theirs)}
						</dd>
						<dd className="text-body">
							{t("conflictMine")}: {row.text(mine)}
						</dd>
					</div>
				))}
				{rows.length < fields.length && <dt className="text-note font-semibold">{t("field_other")}</dt>}
			</dl>
			<div className="flex flex-wrap gap-2">
				<Button onClick={onKeepTheirs}>{t("keepTheirs")}</Button>
				<Button onClick={onKeepMine}>{t("keepMine")}</Button>
			</div>
		</section>
	);
}
