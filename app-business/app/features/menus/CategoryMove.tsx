import type { DishCategoryChoice } from "@shared/contracts/menus";
import type { MenuItem } from "@shared/domain/menu";
import { useT } from "../../lib/i18n";
import { Button } from "../../ui";
import { useItemPostCounts } from "./useItemPosts";
import { menuMessages } from "./messages";

/**
 * 登録済みの料理の種類を変更すると、何が移り、何が残るか。保存の前に、件数とともに示す。
 * 該当が 0 件の項目は表示しない。
 */
export function CategoryMove({
	item,
	from,
	to,
	mediaCount,
	sectionName,
	onEditSection,
}: {
	item: MenuItem;
	from: DishCategoryChoice;
	to: DishCategoryChoice;
	/** 入力中の、店舗の写真・動画の点数 */
	mediaCount: number;
	/** 料理が入っている見出し。種類を変更しても変わらない */
	sectionName: string | null;
	onEditSection: () => void;
}) {
	const t = useT(menuMessages);
	const { data: counts, error, refetch } = useItemPostCounts(item);
	const list = (parts: [count: number, key: "moveMedia" | "moveAdded" | "movePosts" | "moveReviews"][]) =>
		parts.filter(([count]) => count > 0).map(([count, key]) => t(key, { n: count }));
	const kept = counts
		? list([
				[counts.guestPosts, "movePosts"],
				[counts.reviews, "moveReviews"],
			]).join(t("moveAnd"))
		: "";
	const moved = counts
		? list([
				[mediaCount, "moveMedia"],
				[counts.addedPosts, "moveAdded"],
			]).join(t("moveAnd"))
		: "";
	// お客様の投稿が表示されなくなることが最も大きい影響のため、先頭に置く
	const lines = [
		kept && t("categoryStays", { from: from.name, list: kept }),
		moved &&
			counts &&
			t(counts.savedMedia > 0 ? "categoryMovesSaved" : "categoryMoves", {
				to: to.name,
				list: moved,
				n: counts.savedMedia,
			}),
	].filter(Boolean);
	return (
		<div className="flex flex-col gap-2 rounded-m bg-surface-2 px-3.5 py-3 text-note text-ink-2">
			<div role="status" aria-busy={!counts && !error} className="flex flex-col gap-1.5">
				<p className="text-body font-bold text-ink">{t("categoryMove", { to: to.name })}</p>
				{!counts && <p>{t(error ? "categoryCountFailed" : "categoryCounting")}</p>}
				{lines.length > 0 && (
					<ul className="flex list-disc flex-col gap-1 pl-[1.2em]">
						{lines.map((line) => (
							<li key={line}>{line}</li>
						))}
					</ul>
				)}
			</div>
			{!counts && error && (
				<Button className="self-start" onClick={() => void refetch()}>
					{t("categoryRecount")}
				</Button>
			)}
			{sectionName !== null && (
				<div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-line pt-2">
					<p className="min-w-48 flex-1">{t("categorySection", { name: sectionName })}</p>
					<Button onClick={onEditSection}>{t("categorySectionEdit")}</Button>
				</div>
			)}
		</div>
	);
}
