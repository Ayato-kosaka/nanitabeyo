import type { MenuItem } from "@shared/domain/menu";
import { addDays } from "@shared/domain/serviceDate";
import { cx } from "../../lib/cx";
import { getLocale, useT } from "../../lib/i18n";
import { formatDateShort } from "../../lib/time";
import { ChipGroup } from "../../ui";
import type { MenuEditor } from "./api";
import { menuMessages } from "./messages";
import { PANEL } from "./Panel";
import { stockChoiceOf, stockChoicesOf } from "./serving";

/**
 * 販売状況。営業中に最も急ぐ操作のため編集欄の先頭に置き、選択した時点で反映する。
 * «お客様に公開する» は保存する項目であり、売り切れとは分けて画面の題の行に置く。
 */
export function StockField({ item, serviceDate, editor }: { item: MenuItem; serviceDate: string; editor: MenuEditor }) {
	const t = useT(menuMessages);
	const choice = stockChoiceOf(item);
	const nextDay = formatDateShort(addDays(serviceDate, 1), getLocale());
	return (
		<section aria-label={t("stock")} className={cx(PANEL, "flex flex-col gap-2.5 px-[18px] py-3.5 max-md:px-4")}>
			<div className="flex flex-wrap items-baseline gap-x-2.5">
				<h2 className="text-section font-bold text-ink">{t("stock")}</h2>
				<p className="text-sub text-ink-3">{t("stockHint")}</p>
			</div>
			<ChipGroup
				label={t("stock")}
				options={stockChoicesOf(item).map((value) => ({ value, label: t(`stock_${value}`) }))}
				value={choice}
				onChange={(next) => void editor.setStock([item], next)}
				className="[&>button]:px-3"
			/>
			{choice !== "available" && (
				<p className="text-note text-ink-2">
					<span className="font-semibold text-danger">{t(`stockNow_${choice}`)}</span>
					{choice === "until_back" ? t("stockStays") : t("stockBack", { date: nextDay })}
				</p>
			)}
		</section>
	);
}
