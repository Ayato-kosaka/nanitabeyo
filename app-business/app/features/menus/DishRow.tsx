import { listingOf, type MenuItem } from "@shared/domain/menu";
import { ImageOff, MoreHorizontal } from "lucide-react";
import { memo } from "react";
import { cx } from "../../lib/cx";
import { getLocale, useT } from "../../lib/i18n";
import { formatDateShort } from "../../lib/time";
import { Badge, Button, IconButton, Menu, Triangle, type BadgeTone, type MenuItem as Operation } from "../../ui";
import { listMessages } from "./listMessages";
import { menuMessages } from "./messages";
import { pauseOf, shownPrices, stockChoiceOf, type StockChoice } from "./serving";
import { StockMenu, type StockContext } from "./StockMenu";
import { money, pausedText, slotsText, stockName } from "./text";
import { LINK_ACCENT, LINK_TINT } from "./tone";

/** 広い幅の列。列の見出しと行で同じ幅を使う（狭い幅では写真の右に重ねて表示する）。変更できない利用者には、選択と操作の列を設けない */
export const columnsOf = (canEdit: boolean) =>
	canEdit
		? "@min-[840px]:grid-cols-[28px_36px_minmax(0,1fr)_116px_76px_88px_184px_44px] @min-[840px]:gap-x-3"
		: "@min-[840px]:grid-cols-[36px_minmax(0,1fr)_116px_76px_88px_184px] @min-[840px]:gap-x-3";
const TONES = { listed: "ok", upcoming: "warn", ended: "neutral", unpublished: "neutral" } as const satisfies Record<
	ReturnType<typeof listingOf>,
	BadgeTone
>;

export type RowActions = {
	open: (item: MenuItem) => void;
	toggle: (id: string) => void;
	stock: (item: MenuItem, choice: StockChoice) => void;
	publish: (item: MenuItem) => void;
	copy: (item: MenuItem) => void;
	remove: (item: MenuItem) => void;
};

/**
 * 一覧の 1 品。
 *
 * 【設計】料理が 300 品でもスクロールが遅れないように、画面の外の行は描画せず（content-visibility）、
 * 変わった行だけを描画し直す（memo。操作の関数は親が同じものを渡し続ける）。
 */
export const DishRow = memo(function DishRow({
	item,
	context,
	canEdit,
	canMarkSoldOut,
	isSelecting,
	isSelected,
	isMarked,
	actions,
}: {
	item: MenuItem;
	context: StockContext;
	canEdit: boolean;
	canMarkSoldOut: boolean;
	/** 狭い幅で選択の欄を表示するか。広い幅では常に表示する */
	isSelecting: boolean;
	isSelected: boolean;
	/** 直前に登録・保存・複製した料理 */
	isMarked: boolean;
	actions: RowActions;
}) {
	const t = useT(listMessages);
	const common = useT(menuMessages);
	const { name, media, dishCategory } = item;
	const isSoldOut = stockChoiceOf(item) !== "available";
	const stock = <span className={cx(isSoldOut && "font-bold text-danger")}>{stockName(item, common)}</span>;
	const pause = pauseOf(item, context.pausedSlots);
	const listing = listingOf(item, context.serviceDate);
	const { amount, lunch } = shownPrices(item);
	const prices =
		lunch === null
			? [
					{
						slot: null,
						text: amount === null ? (item.priceNote ?? common("noPrice")) : money(amount, item.priceCurrency),
					},
				]
			: [
					{ slot: common("slot_lunch"), text: money(lunch, item.priceCurrency) },
					{
						slot: common("slot_dinner"),
						text: amount === null ? common("noPrice") : money(amount, item.priceCurrency),
					},
				];
	const video = media.find((one) => one.video)?.video;
	const operations: { items: Operation[] }[] = [
		{
			items: [
				{ key: "edit", label: t("edit"), onSelect: () => actions.open(item) },
				{ key: "publish", label: t(item.isPublished ? "unpublish" : "publish"), onSelect: () => actions.publish(item) },
				{ key: "copy", label: common("copy"), description: common("copyHint"), onSelect: () => actions.copy(item) },
			],
		},
		{
			items: [
				{
					key: "remove",
					label: common("remove"),
					description: common("removeHint"),
					isDanger: true,
					onSelect: () => actions.remove(item),
				},
			],
		},
	];
	return (
		<li
			data-item={item.id}
			data-marked={isMarked || undefined}
			className={cx(
				"relative grid items-center gap-x-3 gap-y-1 px-[18px] py-2.5 [contain-intrinsic-size:auto_88px] [content-visibility:auto] max-md:px-4",
				columnsOf(canEdit),
				isSelecting ? "grid-cols-[28px_36px_minmax(0,1fr)_auto]" : "grid-cols-[36px_minmax(0,1fr)_auto]",
				isMarked ? LINK_TINT : isSelected ? "bg-surface-2" : (canEdit || isSelecting) && "hover-fine:bg-surface-2",
			)}>
			{canEdit && (
				<label
					className={cx(
						"relative z-1 row-span-2 -mx-2 -my-3 flex size-tap items-center justify-center @min-[840px]:row-span-1",
						!isSelecting && "hidden @min-[840px]:flex",
					)}>
					<input
						type="checkbox"
						aria-label={t("selectItem", { name })}
						checked={isSelected}
						onChange={() => actions.toggle(item.id)}
						className={cx("size-5", LINK_ACCENT)}
					/>
				</label>
			)}
			<span className="row-span-2 self-start @min-[840px]:row-span-1 @min-[840px]:self-center">
				{media.length > 0 ? (
					<img
						src={media[0].thumbnailUrl}
						alt=""
						loading="lazy"
						decoding="async"
						draggable={false}
						className={cx(
							"aspect-9/16 w-9 rounded-s bg-surface-3 object-cover",
							(item.stock !== "available" || listing !== "listed" || pause.isWhole) && "opacity-50",
						)}
					/>
				) : (
					<span
						role="img"
						aria-label={t("noPhoto")}
						className="flex aspect-9/16 w-9 items-center justify-center rounded-s border border-dashed border-line-input text-ink-3">
						<ImageOff aria-hidden className="size-4" />
					</span>
				)}
			</span>
			<div
				className={cx(
					"flex min-w-0 flex-col",
					// 狭い幅で操作の列が無い場合は、価格の行を次の段に置く
					(!canEdit || isSelecting) && "col-span-2 @min-[840px]:col-span-1",
				)}>
				{canEdit ? (
					<button
						type="button"
						aria-label={t(isSelecting ? "selectItem" : "openItem", { name })}
						onClick={() => (isSelecting ? actions.toggle(item.id) : actions.open(item))}
						className="line-clamp-2 text-left text-body font-semibold [overflow-wrap:anywhere] after:absolute after:inset-0 after:content-['']">
						{name}
					</button>
				) : (
					<span className="line-clamp-2 text-body font-semibold [overflow-wrap:anywhere]">{name}</span>
				)}
				<span className={cx("text-note", dishCategory ? "text-ink-3" : "font-semibold text-warn")}>
					{dishCategory?.name ?? t("noCategory")}
				</span>
				{video && video.status !== "completed" && (
					<span className={cx("text-note", video.status === "failed" ? "font-semibold text-danger" : "text-ink-3")}>
						{t(video.status === "failed" ? "videoFailed" : "converting")}
					</span>
				)}
			</div>
			<div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1 text-body @min-[840px]:contents">
				<span
					className={cx(
						"flex min-w-0 flex-wrap items-baseline gap-x-2 tabular-nums @min-[840px]:flex-col @min-[840px]:items-end",
						amount === null && !item.priceNote && "text-ink-3",
					)}>
					{prices.map(({ slot, text }) => (
						<span key={slot} className="line-clamp-2 [overflow-wrap:anywhere]">
							{slot && <span className="text-sub text-ink-3">{slot} </span>}
							{text}
						</span>
					))}
					{amount !== null && !item.priceIncludesTax && <span className="text-sub text-ink-3">{t("taxOut")}</span>}
				</span>
				<span className="text-note text-ink-2">{slotsText(item.servingSlots, common)}</span>
				<span className="flex flex-col items-start">
					<Badge tone={TONES[listing]}>{t(`listing_${listing}`)}</Badge>
					{listing === "upcoming" && item.listedFrom && (
						<span className="text-sub text-ink-3 @max-[840px]:hidden">
							{t("listing_upcomingFrom", { date: formatDateShort(item.listedFrom, getLocale()) })}
						</span>
					)}
				</span>
			</div>
			<div className="flex min-w-0 flex-col items-end gap-1 @min-[840px]:items-start">
				{canMarkSoldOut && !isSelecting ? (
					<StockMenu
						items={[item]}
						context={context}
						trigger={
							<Button
								aria-label={t("stockLabel", { name, state: stockName(item, common) })}
								// 行の全体が編集のボタンになるため、その前面に置く
								className="relative z-1 !gap-1.5 !px-2.5 !text-note">
								{stock}
								<Triangle />
							</Button>
						}
						onSelect={(_, choice) => actions.stock(item, choice)}
					/>
				) : (
					<span className="text-note text-ink-2">{stock}</span>
				)}
				{pause.slots.length > 0 && <span className="text-sub text-ink-3">{pausedText(pause, common)}</span>}
			</div>
			{canEdit && !isSelecting && (
				<div className="relative z-1 col-start-3 row-start-1 justify-self-end @min-[840px]:col-start-auto @min-[840px]:row-start-auto">
					<Menu
						label={t("itemMore", { name })}
						align="end"
						groups={operations}
						trigger={
							<IconButton label={t("itemMore", { name })}>
								<MoreHorizontal aria-hidden className="size-5" />
							</IconButton>
						}
					/>
				</div>
			)}
		</li>
	);
});
