import { listingOf, type MenuItem } from "@shared/domain/menu";
import { CircleCheck, CircleMinus, EyeOff } from "lucide-react";
import type { ReactNode } from "react";
import { cx } from "../../lib/cx";
import { useT } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { useNow } from "../../offline";
import { Button, Menu, Triangle } from "../../ui";
import type { MenuEditor } from "./api";
import { listMessages } from "./listMessages";
import { menuMessages } from "./messages";
import { soldOutChoicesOf, stockChoiceOf } from "./serving";
import { backDayText, soldOutText } from "./text";

/**
 * 公開と販売の状態の 1 行と、売り切れの操作。営業中に最も急ぐ操作のため、選択した時点で反映する。
 *
 * 【設計】状態は、保存済みの内容だけを示す（入力中の変更は、保存の帯で示す）。売り切れの範囲は、ボタンを押した後に、
 * 操作の全文から選択する。提供する時間帯の選択肢と並べて置くと、どちらが本日だけの操作かを見分けられない。
 */
export function StockField({
	item,
	servingSlots,
	serviceDate,
	editor,
	children,
}: {
	item: MenuItem;
	/** 入力中の、提供する時間帯 */
	servingSlots: MenuItem["servingSlots"];
	serviceDate: string;
	editor: MenuEditor;
	/** 同じ行の右端に置く、ほかの操作 */
	children?: ReactNode;
}) {
	const t = useT(menuMessages);
	const list = useT(listMessages);
	const { store } = useStore();
	const soldOut = soldOutText(item, backDayText(serviceDate, useNow(), store.timeZone, t), t);
	const listing = listingOf(item, serviceDate);
	const isListed = listing === "listed";
	const current = stockChoiceOf(item);
	const Icon = soldOut ? CircleMinus : isListed ? CircleCheck : EyeOff;
	return (
		<div className="flex w-full min-w-0 flex-wrap items-center gap-x-3 gap-y-2 md:justify-end md:gap-x-2">
			<p
				role="status"
				className={cx("flex min-w-0 flex-1 items-start gap-1.5 text-body", soldOut && "max-md:basis-full")}>
				<Icon
					aria-hidden
					className={cx("mt-px size-5 shrink-0", soldOut ? "text-danger" : isListed ? "text-ok" : "text-ink-3")}
				/>
				<span className="min-w-0">
					{!isListed && <span className="font-semibold">{list(`listing_${listing}`)}</span>}
					{!isListed && "・"}
					{soldOut ? (
						<>
							<span className="font-bold text-danger">{soldOut.target}</span>
							<span className="text-ink-2">{soldOut.until}</span>
						</>
					) : (
						<span className="font-semibold">{t(isListed ? "stockNow_listed" : "stockNow_available")}</span>
					)}
				</span>
			</p>
			<div className={cx("flex items-center gap-2", soldOut && "max-md:w-full")}>
				{soldOut && <Button onClick={() => void editor.setStock([item], "available")}>{t("stockPutBack")}</Button>}
				<Menu
					label={t("stockSet")}
					align="end"
					trigger={
						<Button variant={soldOut ? "quiet" : "secondary"} className={cx(soldOut && "md:px-2.5")}>
							{t(soldOut ? "stockChange" : "stockSet")}
							<Triangle />
						</Button>
					}
					groups={[
						{
							heading: t("stockHint"),
							items: soldOutChoicesOf(item, { servingSlots })
								.filter(({ choice }) => choice !== current)
								.map(({ choice, needsSave }) => ({
									key: choice,
									label: t(`stockSet_${choice}`),
									disabledReason: needsSave ? t("stockNeedsSave") : undefined,
									onSelect: () => void editor.setStock([item], choice),
								})),
						},
					]}
				/>
				{children && <div className="ml-auto">{children}</div>}
			</div>
		</div>
	);
}
