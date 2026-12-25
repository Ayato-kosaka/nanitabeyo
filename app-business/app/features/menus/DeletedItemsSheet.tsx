import type { DeletedItem } from "@shared/contracts/menus";
import { useQuery } from "@tanstack/react-query";
import { apiFetch, storePath } from "../../lib/api";
import { useT } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { Button, EmptyState, ErrorState, Sheet, showToast, SkeletonRows } from "../../ui";
import { menuKeys, type MenuEditor } from "./api";
import { listMessages } from "./listMessages";
import { useWhen } from "./text";

/** 削除した料理の復元。«元に戻す» の通知が消えた後も、30 日以内であれば復元できる */
export function DeletedItemsSheet({ editor, onClose }: { editor: MenuEditor; onClose: () => void }) {
	const t = useT(listMessages);
	const when = useWhen();
	const { store } = useStore();
	const deleted = useQuery({
		queryKey: menuKeys.deleted(store.id),
		staleTime: 0,
		queryFn: ({ signal }) => apiFetch<DeletedItem[]>(storePath(store.id, "/menu-items/deleted"), { signal }),
	});
	const restore = async (item: DeletedItem) => {
		if (!(await editor.restoreItem(item.id))) return;
		showToast({ message: t("deletedRestored", { name: item.name }) });
		await deleted.refetch();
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
							<Button isBusy={editor.isBusy} onClick={() => void restore(item)}>
								{t("deletedRestore")}
							</Button>
						</li>
					))}
				</ul>
			)}
		</Sheet>
	);
}
