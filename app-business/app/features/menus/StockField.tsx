import type { MenuItem } from "@shared/domain/menu";
import { cx } from "../../lib/cx";
import { useT } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { useNow } from "../../offline";
import { Button, ChipGroup } from "../../ui";
import type { MenuEditor } from "./api";
import { menuMessages } from "./messages";
import { Panel } from "./Panel";
import { servesBoth, SOLD_OUT_CHOICES, stockChoiceOf, stockChoicesOf } from "./serving";
import { backDayText } from "./text";

/**
 * 販売状況。営業中に最も急ぐ操作のため編集欄の先頭に置き、選択した時点で反映する。
 * 現在の状態を文で示し、その下に売り切れの操作を置く。«お客様に公開する» は保存する項目であり、画面の題の行に置く。
 */
export function StockField({
	item,
	servingSlots,
	serviceDate,
	editor,
}: {
	item: MenuItem;
	/** 入力中の、提供する時間帯 */
	servingSlots: MenuItem["servingSlots"];
	serviceDate: string;
	editor: MenuEditor;
}) {
	const t = useT(menuMessages);
	const { store } = useStore();
	const date = backDayText(serviceDate, useNow(), store.timeZone, t);
	const choice = stockChoiceOf(item);
	const isBoth = servesBoth(item);
	const choices = stockChoicesOf(item);
	return (
		<Panel title={t("stock")}>
			<div className="flex flex-col gap-3">
				<div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
					<div role="status" className="min-w-48 flex-1">
						<p className={cx("text-body font-bold", choice === "available" ? "text-ok" : "text-danger")}>
							{t(choice === "available" && isBoth ? "stockNow_both" : `stockNow_${choice}`)}
						</p>
						{choice !== "available" && (
							<p className="text-note text-ink-2">
								{choice === "until_back" ? t("stockStays") : t("stockBack", { date })}
							</p>
						)}
					</div>
					{choice !== "available" && (
						<Button onClick={() => void editor.setStock([item], "available")}>{t("stockPutBack")}</Button>
					)}
				</div>
				<div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
					<span className="text-body font-semibold">{t("stockSet")}</span>
					<ChipGroup
						label={t("stockSet")}
						options={SOLD_OUT_CHOICES.filter((value) => choices.includes(value)).map((value) => ({
							value,
							label: t(`stockSet_${value}`),
						}))}
						value={choice === "available" ? null : choice}
						onChange={(next) => void editor.setStock([item], next)}
						className="gap-1.5! [&>button]:px-3"
					/>
				</div>
				<p className="text-note text-ink-3">
					{t("stockHint")}
					{choice === "available" && t("stockRule")}
				</p>
				{!isBoth && servesBoth({ servingSlots }) && <p className="text-note text-ink-2">{t("stockNeedsSave")}</p>}
			</div>
		</Panel>
	);
}
