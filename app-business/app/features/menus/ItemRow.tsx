import type { MenuItem } from "@shared/domain/menu";
import { ImageOff } from "lucide-react";
import { memo } from "react";
import { cx } from "../../lib/cx";
import { useT } from "../../lib/i18n";
import { Badge, Button } from "../../ui";
import { menuMessages } from "./messages";
import { money } from "./text";

/**
 * 一覧の 1 品。
 *
 * 【設計】品 200 の店でも指に付いてくるように、見えていない行は描かせず（content-visibility）、
 * 変わった行だけを描き直す（memo。渡す関数は親が使い回す）。
 */
export const ItemRow = memo(function ItemRow({
	item,
	canOpen,
	canMarkSoldOut,
	isSelecting,
	isSelected,
	onOpen,
	onToggle,
	onStock,
}: {
	item: MenuItem;
	canOpen: boolean;
	canMarkSoldOut: boolean;
	isSelecting: boolean;
	isSelected: boolean;
	onOpen: (id: string) => void;
	onToggle: (id: string) => void;
	onStock: (item: MenuItem) => void;
}) {
	const t = useT(menuMessages);
	const isSoldOut = item.stock !== "available";
	const isPressable = canOpen || isSelecting;
	const isPriceMissing = item.priceAmount === null && !item.priceNote;
	const price =
		item.priceAmount === null ? (item.priceNote ?? t("noPrice")) : money(item.priceAmount, item.priceCurrency);
	const note = [item.priceAmount !== null && item.priceNote, item.description].filter(Boolean).join(" ／ ");
	return (
		<li
			className={cx(
				"relative flex min-h-16 items-center gap-3 py-2 pr-1 pl-1 [contain-intrinsic-size:auto_80px] [content-visibility:auto]",
				isPressable && "hover-fine:bg-surface-2",
				isSelected && "bg-surface-2",
			)}>
			{isSelecting && (
				<label className="flex size-tap shrink-0 items-center justify-center after:absolute after:inset-0 after:content-['']">
					<input
						type="checkbox"
						aria-label={item.name}
						checked={isSelected}
						onChange={() => onToggle(item.id)}
						className="size-6 accent-cta"
					/>
				</label>
			)}
			{item.photos.length > 0 ? (
				<img
					src={item.photos[0].thumbnailUrl}
					alt=""
					loading="lazy"
					decoding="async"
					draggable={false}
					className={cx(
						"aspect-9/16 h-16 shrink-0 rounded-s bg-surface-2 object-cover",
						(isSoldOut || item.isHidden) && "opacity-50",
					)}
				/>
			) : (
				<span
					aria-hidden
					className="flex aspect-9/16 h-16 shrink-0 items-center justify-center rounded-s bg-surface-2 text-ink-disabled">
					<ImageOff className="size-4" />
				</span>
			)}
			<div className="flex min-w-0 flex-1 flex-col">
				{canOpen && !isSelecting ? (
					<button
						type="button"
						aria-label={t("openItem", { name: item.name })}
						onClick={() => onOpen(item.id)}
						className="line-clamp-2 text-left text-body font-semibold text-balance after:absolute after:inset-0 after:content-['']">
						{item.name}
					</button>
				) : (
					<span className="line-clamp-2 text-body font-semibold text-balance">{item.name}</span>
				)}
				{/* スマホは値段を名前の下へ。横に並べると、名前が 5 文字ごとに折れる */}
				<span className="truncate text-note text-ink-3">
					<span className={cx("text-body tabular-nums sm:hidden", !isPriceMissing && "text-ink")}>{price}</span>
					{note && <span className="max-sm:pl-2">{note}</span>}
				</span>
				{(isSoldOut || item.isHidden || !item.dishCategory) && (
					<span className="flex flex-wrap gap-1 pt-0.5">
						{isSoldOut && <Badge tone="danger">{t(item.stock === "today" ? "stock_today" : "stock_until_back")}</Badge>}
						{item.isHidden && <Badge>{t("hidden")}</Badge>}
						{!item.dishCategory && <Badge tone="warn">{t("noCategory")}</Badge>}
					</span>
				)}
			</div>
			<span
				className={cx(
					"shrink-0 text-right text-body tabular-nums max-sm:hidden",
					isPriceMissing ? "text-ink-3" : "text-ink",
				)}>
				{price}
			</span>
			{canMarkSoldOut && !isSelecting && (
				<Button
					variant="secondary"
					aria-label={t(isSoldOut ? "putBackLabel" : "markSoldOutLabel", { name: item.name })}
					onClick={() => onStock(item)}
					// 行全体が編集のリンクなので、その上に重ねる
					className={cx(
						"relative z-1 min-w-[112px] shrink-0 !px-1.5 !text-note sm:min-w-[136px] sm:!text-body",
						!isSoldOut && "border-line font-normal text-ink-2",
					)}>
					{t(isSoldOut ? "putBack" : "markSoldOut")}
				</Button>
			)}
		</li>
	);
});
