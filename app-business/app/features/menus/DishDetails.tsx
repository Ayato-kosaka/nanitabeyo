import { ALLERGEN_WORDS } from "@shared/domain/import/allergens";
import { MENU_LABELS, servedSlots, type MenuItem, type MenuSection } from "@shared/domain/menu";
import { ChevronDown } from "lucide-react";
import { cx } from "../../lib/cx";
import { useT } from "../../lib/i18n";
import { Checkbox, ChipMultiGroup, Field, Select, Textarea } from "../../ui";
import { AllergyField } from "./AllergyField";
import { AmountInput } from "./AmountInput";
import { Disclosure } from "./Disclosure";
import type { DraftField, ItemDraft } from "./itemDraft";
import { menuMessages } from "./messages";
import { OptionsField } from "./OptionsField";
import { PANEL } from "./Panel";
import { PeriodField } from "./PeriodField";
import { ServeTimeField } from "./ServeTimeField";
import { money, periodText, serveTimeText } from "./text";
import { TranslationsField } from "./TranslationsField";

const NO_SECTION = "none";
/** 設定した内容の区切り */
const SEPARATOR = "／";

/** 料理の一覧での見出しの欄。閉じた項目の中にあるため、ほかの欄から移動するときに使う */
export const SECTION_FIELD_ID = "dish-section";

/** 登録に必須でない項目。全体を 1 行に閉じておき、設定した値だけを示す。開くと、項目ごとに開閉できる */
export function DishDetails({
	draft,
	item,
	sections,
	serviceDate,
	errorOf,
	onChange,
}: {
	draft: ItemDraft;
	/** 登録済みの料理。登録前は null */
	item: MenuItem | null;
	sections: readonly MenuSection[];
	serviceDate: string;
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
	const options = draft.options
		.filter(({ name }) => name.trim() !== "")
		.map(({ name, priceDelta, servingSlot }) => {
			const delta = priceDelta ?? 0;
			// 全角のかっこの後ろは、空けなくても離れて見える
			const space = name.endsWith("）") ? "" : " ";
			const option = delta === 0 ? name : `${name}${space}${delta > 0 ? "+" : "−"}${money(Math.abs(delta))}`;
			// 提供しない時間帯の追加が残っている場合も、どの時間帯のものかを示す
			return servingSlot ? t("optionIn", { option, slot: t(`serve_${servingSlot}`) }) : option;
		});
	const served = servedSlots(draft.servingSlots);
	const hasUnserved = draft.options.some(
		({ name, servingSlot }) => name.trim() !== "" && servingSlot !== null && !served.includes(servingSlot),
	);
	const prices = [
		draft.takeoutPriceAmount !== null && t("previewTakeout", { price: money(draft.takeoutPriceAmount) }),
		draft.deliveryPriceAmount !== null && t("previewDelivery", { price: money(draft.deliveryPriceAmount) }),
		draft.isAlcohol && t("alcohol"),
	].filter(Boolean);
	const labels = [draft.isSignature && t("signature"), ...draft.labels.map((label) => t(`label_${label}`))].filter(
		Boolean,
	);
	const hours = draft.serveFromMinute !== null && serveTimeText(draft, t);
	const hasPeriod = draft.listedFrom !== null || draft.listedUntil !== null;
	const rows = (
		<>
			<Disclosure
				title={t("descriptionAndSection")}
				isOpen
				summary={[draft.description.trim(), section && t("sectionIs", { name: section.name })]
					.filter(Boolean)
					.join(SEPARATOR)}>
				<Field label={t("description")} hint={t("descriptionHint")}>
					<Textarea
						value={draft.description}
						maxLength={1000}
						onChange={(event) => onChange({ description: event.target.value })}
					/>
				</Field>
				<div id={SECTION_FIELD_ID}>
					<Field label={t("section")} hint={t("sectionHint")}>
						<Select
							className="sm:max-w-96"
							options={[
								{ value: NO_SECTION, label: t("noSection") },
								...sections.map(({ id, name }) => ({ value: id, label: name })),
							]}
							value={draft.sectionId ?? NO_SECTION}
							onChange={(value) => onChange({ sectionId: value === NO_SECTION ? null : value })}
						/>
					</Field>
				</div>
			</Disclosure>
			<Disclosure title={t("allergy")} summary={allergy}>
				<AllergyField
					draft={draft}
					checkedMs={item?.allergenCheckedMs ?? null}
					onChange={onChange}
					error={errorOf("allergy")}
				/>
			</Disclosure>
			<Disclosure title={t("otherPrices")} summary={prices.join(SEPARATOR)}>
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
				title={t("options")}
				summary={options.join("、")}
				note={hasUnserved && <span className="font-semibold text-warn">{t("optionsUnserved")}</span>}>
				<OptionsField
					options={draft.options}
					servingSlots={draft.servingSlots}
					onChange={(options) => onChange({ options })}
				/>
			</Disclosure>
			<Disclosure title={t("periodAndHours")} summary={[periodText(draft, t), hours].filter(Boolean).join(SEPARATOR)}>
				<PeriodField value={draft} today={serviceDate} error={errorOf("period")} onChange={onChange} />
				<ServeTimeField
					from={draft.serveFromMinute}
					until={draft.serveUntilMinute}
					error={errorOf("serveTime")}
					onChange={(serveFromMinute, serveUntilMinute) => onChange({ serveFromMinute, serveUntilMinute })}
				/>
			</Disclosure>
			<Disclosure title={t("labels")} summary={labels.join("・")}>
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
		</>
	);
	/** 設定した内容。長い説明は末尾に置き、ほかの内容が省略されないようにする */
	const set = [
		section && t("sectionIs", { name: section.name }),
		...prices,
		...options,
		hasPeriod && periodText(draft, t),
		hours,
		...labels,
		draft.description.trim(),
	].filter(Boolean);
	// アレルギーの «未確認» は、設定を省略してよい項目と見分けられるように、常に先頭に示す
	const summary = [`${t("allergy")}: ${allergy}`, ...set].join(SEPARATOR);
	return (
		<details
			aria-label={t("details")}
			className={cx(PANEL, "group/all [&_details[open]>summary_[data-summary]]:hidden")}>
			<summary className="flex min-h-16 list-none items-center gap-3 px-[18px] py-2.5 max-md:px-4 [&::-webkit-details-marker]:hidden">
				<span className="flex min-w-0 flex-1 flex-col">
					<span className="text-section font-bold">{t("details")}</span>
					{/* 開いた後は、中の各行が同じ内容を示す */}
					<span className="line-clamp-2 text-note text-pretty text-ink-3 group-open/all:hidden">
						{summary}
						{/* 狭い幅では 2 行になるため、表示しない */}
						{set.length === 0 && <span className="max-md:hidden">{`${SEPARATOR}${t("detailsList")}`}</span>}
					</span>
					{hasUnserved && (
						<span className="text-note font-semibold text-warn group-open/all:hidden">{t("optionsUnserved")}</span>
					)}
				</span>
				<ChevronDown aria-hidden className="size-5 shrink-0 text-ink-3 group-open/all:rotate-180" />
			</summary>
			<div className="border-t border-line px-[18px] max-md:px-4 [&>details:first-child]:border-t-0">{rows}</div>
		</details>
	);
}
