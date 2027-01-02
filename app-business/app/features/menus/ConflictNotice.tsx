import { ALLERGEN_WORDS } from "@shared/domain/import/allergens";
import { useT } from "../../lib/i18n";
import { Button } from "../../ui";
import type { DraftField, ItemDraft } from "./itemDraft";
import { menuMessages } from "./messages";
import { slotChoiceOf } from "./slots";
import { money, periodText, pricesText, serveTimeText } from "./text";

/** ほかの担当者と同じ項目を変更した場合に、両方の値を並べ、どちらを残すかを店舗が決める */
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
	/** 文字で比較できる値だけを表示する。写真や翻訳は «ほかの項目» にまとめる */
	const shown: Partial<Record<DraftField, { label: string; text: (draft: ItemDraft) => string }>> = {
		name: { label: t("name"), text: (draft) => draft.name },
		price: { label: t("price"), text: (draft) => pricesText(draft, t) },
		takeoutPrice: { label: t("takeoutPrice"), text: (draft) => amount(draft.takeoutPriceAmount) },
		deliveryPrice: { label: t("deliveryPrice"), text: (draft) => amount(draft.deliveryPriceAmount) },
		priceTax: {
			label: t("priceTax"),
			text: (draft) => t(draft.priceIncludesTax ? "taxIncluded" : "taxExcluded"),
		},
		priceNote: { label: t("priceNote"), text: (draft) => draft.priceNote || t("blank") },
		category: { label: t("category"), text: (draft) => draft.dishCategory?.name ?? t("notSet") },
		published: { label: t("published"), text: (draft) => t(draft.isPublished ? "listing_on" : "listing_off") },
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
			text: (draft) => serveTimeText(draft, t),
		},
		slots: { label: t("servingSlots"), text: (draft) => t(`serve_${slotChoiceOf(draft.servingSlots)}`) },
		period: { label: t("period"), text: (draft) => periodText(draft, t) },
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
