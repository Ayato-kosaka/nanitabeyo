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
	sectionName,
}: {
	item: MenuItem;
	from: DishCategoryChoice;
	/** 選択する前は null */
	to: DishCategoryChoice | null;
	/** 料理が入っている見出し。種類を変更しても変わらない */
	sectionName: string | null;
}) {
	const t = useT(menuMessages);
	const linkedCount = useItemPosts(item).data?.pages[0].linked.length ?? 0;
	const target = to ? t("categoryNamed", { name: to.name }) : t("categoryNew");
	const lines = [
		t("categoryMoves", { n: item.media.length, to: target }),
		t("categorySaved", { to: target }),
		t("categoryStays", { from: from.name }),
		linkedCount > 0 && t("categoryLinked", { n: linkedCount }),
		sectionName !== null && t("categorySection", { name: sectionName }),
	].filter((line): line is string => Boolean(line));
	return (
		<div role="status" className="flex flex-col gap-1.5 rounded-m bg-surface-2 px-3.5 py-3 text-note text-ink-2">
			<p className="text-body font-bold text-ink">
				{to ? t("categoryMove", { from: from.name, to: to.name }) : t("categoryMoveIf")}
			</p>
			<ul className="flex list-disc flex-col gap-1 pl-[1.2em]">
				{lines.map((line) => (
					<li key={line}>{line}</li>
				))}
			</ul>
		</div>
	);
}
