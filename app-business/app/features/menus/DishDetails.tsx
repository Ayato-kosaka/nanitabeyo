import { ALLERGEN_WORDS } from "@shared/domain/import/allergens";
import { MENU_LABELS, SERVING_SLOTS, STOCK_STATES, type MenuItem, type MenuSection } from "@shared/domain/menu";
import { ChevronDown } from "lucide-react";
import type { ReactNode } from "react";
import { useT } from "../../lib/i18n";
import { Checkbox, ChipGroup, ChipMultiGroup, Field, Select, Textarea } from "../../ui";
import { AllergyField } from "./AllergyField";
import { AmountInput } from "./AmountInput";
import type { MenuEditor } from "./api";
import { Disclosure } from "./Disclosure";
import type { DraftField, ItemDraft } from "./itemDraft";
import { menuMessages } from "./messages";
import { OptionsField } from "./OptionsField";
import { PANEL } from "./Panel";
import { PeriodField } from "./PeriodField";
import { ServeTimeField } from "./ServeTimeField";
import { money, periodText, serveTimeText, slotsText } from "./text";
import { TranslationsField } from "./TranslationsField";

const NO_SECTION = "none";
/** すべての時間帯を選択した状態は «終日» と同じ */
const toSlots = (value: ItemDraft["servingSlots"]) => (value.length === SERVING_SLOTS.length ? [] : value);

/** 詳しく設定する。登録に必須でない項目を閉じておき、設定済みの内容を見出しの下に表示する */
export function DishDetails({
	draft,
	item,
	sections,
	serviceDate,
	editor,
	errorOf,
	onChange,
}: {
	draft: ItemDraft;
	/** 登録済みの料理。登録前は null */
	item: MenuItem | null;
	sections: readonly MenuSection[];
	serviceDate: string;
	editor: MenuEditor;
	errorOf: (field: DraftField) => string | null;
	onChange: (part: Partial<ItemDraft>) => void;
}) {
	const t = useT(menuMessages);
	const section = sections.find(({ id }) => id === draft.sectionId);
	const allergens = [...draft.allergens, ...draft.mayContain].map(
		(code) => ALLERGEN_WORDS.find((word) => word.code === code)?.label ?? code,
	);
	const allergy =
		draft.allergenStatus === "listed" && allergens.length > 0
			? allergens.join("・")
			: t(`allergy_${draft.allergenStatus}`);
	const options = draft.options.filter(({ name }) => name.trim() !== "").map(({ name }) => name);
	const prices = [
		draft.takeoutPriceAmount !== null && `${t("takeoutPrice")} ${money(draft.takeoutPriceAmount)}`,
		draft.deliveryPriceAmount !== null && `${t("deliveryPrice")} ${money(draft.deliveryPriceAmount)}`,
		draft.isAlcohol && t("alcohol"),
	].filter(Boolean);
	const labels = [draft.isSignature && t("signature"), ...draft.labels.map((label) => t(`label_${label}`))].filter(
		Boolean,
	);
	const hasPeriod = draft.listedFrom !== null || draft.listedUntil !== null;
	const summary = [
		section?.name,
		slotsText(draft.servingSlots, t),
		draft.description.trim() !== "" && t("description"),
		`${t("allergy")}: ${allergy}`,
		options.length > 0 && t("options"),
		hasPeriod && periodText(draft, t),
		...prices,
		...labels,
	].filter(Boolean);
	return (
		<details className={`${PANEL} group/all`}>
			<summary className="flex min-h-16 list-none items-center gap-3 px-[18px] py-2.5 max-md:px-4 [&::-webkit-details-marker]:hidden">
				<span className="flex min-w-0 flex-1 flex-col">
					<span className="text-section font-bold">{t("details")}</span>
					<span className="line-clamp-2 text-note text-ink-3">{summary.join(" ／ ")}</span>
				</span>
				<ChevronDown aria-hidden className="size-5 shrink-0 text-ink-3 group-open/all:rotate-180" />
			</summary>
			<div className="flex flex-col gap-5 border-t border-line p-[18px] pb-0 max-md:p-4 max-md:pb-0">
				<div className="grid gap-5 sm:grid-cols-2">
					<Field label={t("section")}>
						<Select
							options={[
								{ value: NO_SECTION, label: t("noSection") },
								...sections.map(({ id, name }) => ({ value: id, label: name })),
							]}
							value={draft.sectionId ?? NO_SECTION}
							onChange={(value) => onChange({ sectionId: value === NO_SECTION ? null : value })}
						/>
					</Field>
					<Labelled label={t("slots")}>
						<ChipGroup
							label={t("slots")}
							options={(["all", ...SERVING_SLOTS] as const).map((value) => ({ value, label: t(`slot_${value}`) }))}
							value={draft.servingSlots.length === 1 ? draft.servingSlots[0] : "all"}
							onChange={(slot) => onChange({ servingSlots: slot === "all" ? [] : toSlots([slot]) })}
						/>
					</Labelled>
				</div>
				<Field label={t("description")} hint={t("descriptionHint")}>
					<Textarea
						value={draft.description}
						maxLength={1000}
						onChange={(event) => onChange({ description: event.target.value })}
					/>
				</Field>
				{item && (
					<Labelled label={t("stock")}>
						<ChipGroup
							label={t("stock")}
							options={STOCK_STATES.map((value) => ({ value, label: t(`stock_${value}`) }))}
							value={item.stock}
							onChange={(state) => void editor.setStock([item], state)}
						/>
						<p className="text-note text-ink-3">{t("stockHint")}</p>
					</Labelled>
				)}
				<div>
					<Disclosure title={t("allergy")} summary={allergy}>
						<AllergyField
							draft={draft}
							checkedMs={item?.allergenCheckedMs ?? null}
							onChange={onChange}
							error={errorOf("allergy")}
						/>
					</Disclosure>
					<Disclosure title={t("options")} summary={options.join("・") || t("notSet")}>
						<OptionsField options={draft.options} onChange={(options) => onChange({ options })} />
					</Disclosure>
					<Disclosure title={t("otherPrices")} summary={prices.join(" ／ ") || t("notSet")}>
						<div className="grid grid-cols-2 gap-3">
							<Field label={t("takeoutPrice")}>
								<AmountInput
									unit={t("yen")}
									value={draft.takeoutPriceAmount}
									onChange={(takeoutPriceAmount) => onChange({ takeoutPriceAmount })}
								/>
							</Field>
							<Field label={t("deliveryPrice")}>
								<AmountInput
									unit={t("yen")}
									value={draft.deliveryPriceAmount}
									onChange={(deliveryPriceAmount) => onChange({ deliveryPriceAmount })}
								/>
							</Field>
							<p className="col-span-2 -mt-1 text-note text-ink-3">{t("notSoldThere")}</p>
						</div>
						<Checkbox
							label={t("alcohol")}
							description={t("alcoholBody")}
							checked={draft.isAlcohol}
							onChange={(isAlcohol) => onChange({ isAlcohol })}
						/>
					</Disclosure>
					<Disclosure
						title={t("periodAndHours")}
						summary={[periodText(draft, t), draft.serveFromMinute !== null && serveTimeText(draft, t)]
							.filter(Boolean)
							.join(" ／ ")}>
						<PeriodField value={draft} today={serviceDate} error={errorOf("period")} onChange={onChange} />
						<ServeTimeField
							from={draft.serveFromMinute}
							until={draft.serveUntilMinute}
							error={errorOf("serveTime")}
							onChange={(serveFromMinute, serveUntilMinute) => onChange({ serveFromMinute, serveUntilMinute })}
						/>
					</Disclosure>
					<Disclosure title={t("labels")} summary={labels.join("・") || t("notSet")}>
						<ChipMultiGroup
							label={t("labels")}
							options={MENU_LABELS.map((value) => ({ value, label: t(`label_${value}`) }))}
							value={draft.labels}
							onChange={(labels) => onChange({ labels })}
						/>
						<Checkbox
							label={t("signature")}
							description={t("signatureBody")}
							checked={draft.isSignature}
							onChange={(isSignature) => onChange({ isSignature })}
						/>
					</Disclosure>
					<TranslationsField
						value={draft.translations}
						onChange={(translations) => onChange({ translations })}
						source={draft}
					/>
				</div>
			</div>
		</details>
	);
}
const Labelled = ({ label, children }: { label: string; children: ReactNode }) => (
	<div className="flex flex-col gap-1.5">
		<span className="text-body font-semibold">{label}</span>
		{children}
	</div>
);
