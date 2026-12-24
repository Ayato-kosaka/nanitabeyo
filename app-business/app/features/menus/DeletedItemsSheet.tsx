import type { DeletedItem, ItemsResult } from "@shared/contracts/menus";
import { useQuery } from "@tanstack/react-query";
import { apiFetch, storePath } from "../../lib/api";
import { useT } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { Button, EmptyState, ErrorState, Sheet, showToast, SkeletonRows } from "../../ui";
import { useMenuActions } from "./api";
import { menuMessages } from "./messages";
import { useWhen } from "./text";

/** 消した品を戻す。«元に戻す» を押しそびれても、30 日のあいだはここから戻る */
export function DeletedItemsSheet({ menuId, onClose }: { menuId: string; onClose: () => void }) {
	const t = useT(menuMessages);
	const when = useWhen();
	const { store } = useStore();
	const { send, isBusy } = useMenuActions();
	const deleted = useQuery({
		queryKey: ["menus", store.id, "deleted", menuId],
		staleTime: 0,
		queryFn: ({ signal }) => apiFetch<DeletedItem[]>(storePath(store.id, `/menus/${menuId}/deleted-items`), { signal }),
	});
	const restore = async (item: DeletedItem) => {
		const items = [{ id: item.id, set: { isDeleted: false } }];
		const result = await send<ItemsResult>("PATCH", "/menu-items", { items });
		if (result.ok) showToast({ message: t("deletedRestored", { name: item.name }) });
	};
	return (
		<Sheet isOpen onClose={onClose} title={t("deletedTitle")} description={t("deletedBody")}>
			{deleted.error && !deleted.data ? (
				<ErrorState error={deleted.error} onRetry={() => void deleted.refetch()} />
			) : !deleted.data ? (
				<SkeletonRows count={3} />
			) : deleted.data.length === 0 ? (
				<EmptyState title={t("deletedEmpty")} />
			) : (
				<ul className="divide-y divide-line border-y border-line">
					{deleted.data.map((item) => (
						<li key={item.id} className="flex min-h-14 items-center gap-3 py-2">
							<div className="flex min-w-0 flex-1 flex-col">
								<span className="text-body font-semibold">{item.name}</span>
								<span className="text-note text-ink-3">{t("deletedAt", { when: when(item.deletedMs) })}</span>
							</div>
							<Button isBusy={isBusy} onClick={() => void restore(item)}>
								{t("deletedRestore")}
							</Button>
						</li>
					))}
				</ul>
			)}
		</Sheet>
	);
}
