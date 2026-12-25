import { ALLERGEN_WORDS } from "@shared/domain/import/allergens";
import type { MenuLanguage, PublicMenu, PublicMenuItem } from "@shared/domain/menu";
import { useDeferredValue, useMemo, useState } from "react";
import type { MenuDetail } from "@shared/contracts/menus";
import { toPublicMenu } from "@shared/domain/menu";
import { cx } from "../../lib/cx";
import { useT } from "../../lib/i18n";
import { formatMinute } from "../../lib/time";
import { Badge, Select } from "../../ui";
import { menuMessages } from "./messages";
import { money } from "./text";

const allergenLabel = (code: string) => ALLERGEN_WORDS.find((word) => word.code === code)?.label ?? code;
const LANGUAGES = ["ja", "en", "zh", "ko"] as const;

/** お客さんの見え方。一般向けの口と同じ `toPublicMenu` を通すので、税込の計算・並び・隠した品がずれない */
export function MenuPreview({ detail }: { detail: MenuDetail }) {
	const t = useT(menuMessages);
	const [language, setLanguage] = useState<(typeof LANGUAGES)[number]>("ja");
	// 品 200 の店で、名前を 1 文字打つたびに全部を描き直して入力を待たせない
	const shown = useDeferredValue(detail);
	const menu = useMemo(
		() => toPublicMenu(shown.menu, shown.sections, shown.items, shown.tax, language),
		[shown, language],
	);
	const label = (value: (typeof LANGUAGES)[number]) =>
		value === "ja" ? "日本語" : t(`lang_${value satisfies MenuLanguage}`);
	return (
		<div className="flex flex-col gap-4">
			<Select
				aria-label={t("previewLanguage")}
				options={LANGUAGES.map((value) => ({ value, label: label(value) }))}
				value={language}
				onChange={setLanguage}
			/>
			<PublicMenuView menu={menu} />
		</div>
	);
}

export function PublicMenuView({ menu }: { menu: PublicMenu }) {
	const t = useT(menuMessages);
	if (menu.sections.length === 0) return <p className="text-body text-ink-3">{t("previewEmpty")}</p>;
	return (
		<div className="flex flex-col gap-6">
			<div>
				<p className="text-section font-bold">{menu.name}</p>
				{menu.description && <p className="text-note text-ink-2">{menu.description}</p>}
				<p className="text-sub text-ink-3">{t("previewTaxNote")}</p>
			</div>
			{menu.sections.map((section) => (
				<section key={section.id ?? "none"} className="flex flex-col gap-1">
					{section.name && <h3 className="text-body font-bold">{section.name}</h3>}
					<ul className="divide-y divide-line">
						{section.items.map((item) => (
							<PublicItem key={item.id} item={item} />
						))}
					</ul>
				</section>
			))}
		</div>
	);
}

function PublicItem({ item }: { item: PublicMenuItem }) {
	const t = useT(menuMessages);
	const { allergens } = item;
	const names = (codes: readonly string[]) => codes.map(allergenLabel).join("・");
	const price = item.price === null ? (item.priceNote ?? t("askStore")) : money(item.price, item.currency);
	const extras = [
		item.price !== null && item.priceNote,
		item.takeoutPrice !== null && t("previewTakeout", { price: money(item.takeoutPrice, item.currency) }),
		item.deliveryPrice !== null && t("previewDelivery", { price: money(item.deliveryPrice, item.currency) }),
		item.serveFromMinute !== null &&
			item.serveUntilMinute !== null &&
			t("previewServe", { from: formatMinute(item.serveFromMinute), until: formatMinute(item.serveUntilMinute) }),
		...item.options.map(
			(option) => `${option.name} ${option.priceDelta < 0 ? "" : "+"}${money(option.priceDelta, item.currency)}`,
		),
	].filter(Boolean);
	return (
		<li className="flex gap-3 py-2.5 [contain-intrinsic-size:auto_120px] [content-visibility:auto]">
			<div className={cx("flex min-w-0 flex-1 flex-col gap-0.5", item.isSoldOut && "text-ink-3")}>
				<div className="flex flex-wrap items-baseline justify-between gap-x-3">
					<span className="text-body font-semibold">{item.name}</span>
					<span className="shrink-0 text-body tabular-nums">{price}</span>
				</div>
				{item.description && <p className="text-note text-ink-2">{item.description}</p>}
				{extras.length > 0 && <p className="text-note text-ink-3">{extras.join(" ／ ")}</p>}
				{(item.isSoldOut || item.labels.length > 0) && (
					<div className="flex flex-wrap gap-1 py-0.5">
						{item.isSoldOut && <Badge>{t("previewSoldOut")}</Badge>}
						{item.labels.map((label) => (
							<Badge key={label} tone="brand">
								{t(`label_${label}`)}
							</Badge>
						))}
					</div>
				)}
				<p className="text-sub text-ink-3">
					{allergens.status === "unchecked" && t("previewAskAllergy")}
					{allergens.status === "none" && t("previewNoAllergy")}
					{allergens.contains.length > 0 && t("previewAllergy", { list: names(allergens.contains) })}
				</p>
				{allergens.mayContain.length > 0 && (
					<p className="text-sub text-ink-3">{t("previewMayContain", { list: names(allergens.mayContain) })}</p>
				)}
			</div>
			{item.photos.length > 0 && (
				<img
					src={item.photos[0].thumbnailUrl}
					alt=""
					loading="lazy"
					decoding="async"
					className={cx(
						"aspect-9/16 w-14 shrink-0 rounded-m bg-surface-2 object-cover",
						item.isSoldOut && "opacity-50",
					)}
				/>
			)}
		</li>
	);
}
