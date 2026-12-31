import type { DishCategoryChoice } from "@shared/contracts/menus";
import type { MenuItem } from "@shared/domain/menu";
import { useT } from "../../lib/i18n";
import { useItemPosts } from "./useItemPosts";
import { menuMessages } from "./messages";

/** 登録済みの料理の種類を変更すると、何が移り、何が残るか。保存の前に表示する */
export function CategoryMove({
	item,
	from,
	to,
}: {
	item: MenuItem;
	from: DishCategoryChoice;
	/** 選択する前は null */
	to: DishCategoryChoice | null;
}) {
	const t = useT(menuMessages);
	const linkedCount = useItemPosts(item).data?.pages[0].linked.length ?? 0;
	return (
		<div role="status" className="flex flex-col gap-1 rounded-m bg-surface-2 px-3.5 py-3 text-note text-ink-2">
			<p className="text-body font-bold text-ink">
				{to ? t("categoryMove", { from: from.name, to: to.name }) : t("categoryMoveIf")}
			</p>
			<p>{t("categoryMoves", { n: item.media.length })}</p>
			<p>{t("categoryStays", { from: from.name })}</p>
			{linkedCount > 0 && <p>{t("categoryLinked", { n: linkedCount })}</p>}
		</div>
	);
}
