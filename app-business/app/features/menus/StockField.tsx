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
import { backDayText, stockTexts } from "./text";

/**
 * 公開と販売の状態の 1 行と、売り切れの操作。営業中に最も急ぐ操作のため、選択した時点で反映する。
 *
 * 【設計】状態は、保存済みの内容だけを示す（入力中の変更は、保存の帯で示す）。売り切れの範囲は、ボタンを押した後に、
 * 操作の全文から選択する。提供する時間帯の選択肢と並べて置くと、どちらが本日だけの操作かを見分けられない。
 * お客様に表示していない料理は、販売中と書かない（公開していると誤解される）。
 */
export function StockField({
	item,
	servingSlots,
	serviceDate,
	editor,
	onShowListing,
	children,
}: {
	item: MenuItem;
	/** 入力中の、提供する時間帯 */
	servingSlots: MenuItem["servingSlots"];
	serviceDate: string;
	editor: MenuEditor;
	/** 公開の設定へ移動する。狭い幅では、設定の欄が最初の画面に入らない */
	onShowListing: () => void;
	/** 同じ行の右端に置く、ほかの操作 */
	children?: ReactNode;
}) {
	const t = useT(menuMessages);
	const list = useT(listMessages);
	const { store } = useStore();
	const backDay = backDayText(serviceDate, useNow(), store.timeZone, t);
	const { parts, until } = stockTexts(item, backDay, t);
	const current = stockChoiceOf(item);
	const isSoldOut = current !== "available";
	const listing = listingOf(item, serviceDate);
	const isListed = listing === "listed";
	const listed = isListed ? list("listing_listed") : t("notShownToGuests", { state: list(`listing_${listing}`) });
	const Icon = isSoldOut ? CircleMinus : isListed ? CircleCheck : EyeOff;
	return (
		<div className="flex w-full min-w-0 flex-wrap items-center gap-x-3 gap-y-2 md:justify-end md:gap-x-2">
			<div
				role="status"
				className={cx("flex min-w-0 flex-1 items-start gap-1.5 text-body", isSoldOut && "max-md:basis-full")}>
				<Icon
					aria-hidden
					className={cx("mt-px size-5 shrink-0", isSoldOut ? "text-danger" : isListed ? "text-ok" : "text-ink-3")}
				/>
				<div className="min-w-0">
					<p className="font-semibold">
						<button
							type="button"
							aria-label={t("toPublishedField", { state: listed })}
							onClick={onShowListing}
							className="relative text-left underline decoration-ink-disabled underline-offset-4 after:absolute after:-inset-x-1 after:-inset-y-3">
							{listed}
						</button>
						{parts
							.filter((part) => isListed || part.isSoldOut)
							.map((part) => (
								<span key={part.text}>
									・<span className={cx(part.isSoldOut && "font-bold text-danger")}>{part.text}</span>
								</span>
							))}
					</p>
					{until && <p className="text-note text-ink-2">{until}</p>}
				</div>
			</div>
			<div className={cx("flex items-center gap-2", isSoldOut && "max-md:w-full")}>
				{isSoldOut && <Button onClick={() => void editor.setStock([item], "available")}>{t("stockPutBack")}</Button>}
				<Menu
					label={t("stockSet")}
					align="end"
					trigger={
						<Button className={cx(isSoldOut && "px-3!")}>
							{t(isSoldOut ? "stockChange" : "stockSet")}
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
									description: choice === "until_back" ? t("soldOutStays") : t("stockSetBack", { date: backDay }),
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
