import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useMemo, useRef } from "react";
import type {
	ItemsResult,
	LayoutInput,
	MenuDetail,
	MenuItemChange,
	MenuList,
	MenuSummary,
	NewMenuItem,
} from "@shared/contracts/menus";
import type { MenuItem, MenuSection, StockState } from "@shared/domain/menu";
import { apiFetch, storePath } from "../../lib/api";
import { useT } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { showToast } from "../../ui";
import { useWrite } from "../photos/useWrite";
import { DEMO_MENU } from "./demo";
import { menuMessages } from "./messages";

/** 品と区分を直せるか。共用の端末では «売り切れ» だけ（1 つ直すたびに店長の番号を聞くことになるため） */
export function useMenuAccess() {
	const { can, canPress, isDemo, isSharedDevice } = useStore();
	return {
		canEdit: can("menu:write") && !isSharedDevice,
		canMarkSoldOut: canPress("menu:sold_out"),
		isDemo,
	};
}

const keys = {
	list: (storeId: string) => ["menus", storeId, "list"] as const,
	detail: (storeId: string, menuId: string) => ["menus", storeId, "detail", menuId] as const,
};

export function useMenus() {
	const { store, isDemo } = useStore();
	return useQuery({
		queryKey: keys.list(store.id),
		queryFn: ({ signal }) =>
			isDemo
				? { menus: [DEMO_MENU.menu], canPublish: true, isLinked: true }
				: apiFetch<MenuList>(storePath(store.id, "/menus"), { signal }),
	});
}
export function useMenu(menuId: string) {
	const { store, isDemo } = useStore();
	return useQuery({
		queryKey: keys.detail(store.id, menuId),
		// お試しの店はこの端末の中だけ。押した売り切れが読み直しで消えないようにする
		staleTime: isDemo ? Number.POSITIVE_INFINITY : undefined,
		queryFn: ({ signal }) =>
			isDemo ? DEMO_MENU : apiFetch<MenuDetail>(storePath(store.id, `/menus/${menuId}`), { signal }),
	});
}

/** メニュー 1 つぶんの操作（公開・下げる・写す・消す・名前） */
export function useMenuActions() {
	const { store } = useStore();
	const client = useQueryClient();
	const { write, isBusy } = useWrite();
	const refresh = useCallback(
		() => void client.invalidateQueries({ queryKey: ["menus", store.id] }),
		[client, store.id],
	);
	const send = useCallback(
		async <T = MenuSummary>(...input: Parameters<typeof write>) => {
			const result = await write<T>(...input);
			refresh();
			return result;
		},
		[write, refresh],
	);
	return { send, isBusy, refresh };
}

/** 直す前の値。そのまま送れば元に戻る */
export function previousValues(item: MenuItem, set: MenuItemChange): MenuItemChange {
	const before: MenuItemChange = {
		sectionId: item.sectionId,
		name: item.name,
		description: item.description,
		priceAmount: item.priceAmount,
		takeoutPriceAmount: item.takeoutPriceAmount,
		deliveryPriceAmount: item.deliveryPriceAmount,
		priceIncludesTax: item.priceIncludesTax,
		isAlcohol: item.isAlcohol,
		priceNote: item.priceNote,
		photos: item.photos.map(({ id }) => ({ id })),
		allergenStatus: item.allergenStatus,
		allergens: [...item.allergens] as MenuItemChange["allergens"],
		mayContain: [...item.mayContain] as MenuItemChange["mayContain"],
		labels: [...item.labels],
		isSignature: item.isSignature,
		isHidden: item.isHidden,
		serveFromMinute: item.serveFromMinute,
		serveUntilMinute: item.serveUntilMinute,
		translations: item.translations,
		dishCategoryId: item.dishCategory?.id ?? null,
		options: [...item.options],
		isDeleted: false,
	};
	return Object.fromEntries(Object.entries(before).filter(([key]) => key in set)) as MenuItemChange;
}

export type ItemEdit = { item: MenuItem; set: MenuItemChange };

/** 開いているメニューの品への操作。画面を先に変え、通らなければ戻す */
export function useMenuEditor(menuId: string) {
	const t = useT(menuMessages);
	const { store, isDemo } = useStore();
	const client = useQueryClient();
	const { write, isBusy } = useWrite();
	const key = useMemo(() => keys.detail(store.id, menuId), [store.id, menuId]);

	const change = useCallback(
		(update: (detail: MenuDetail) => MenuDetail) =>
			client.setQueryData<MenuDetail>(key, (detail) => detail && update(detail)),
		[client, key],
	);
	const reload = useCallback(async () => {
		void client.invalidateQueries({ queryKey: keys.list(store.id) });
		await client.invalidateQueries({ queryKey: key });
	}, [client, key, store.id]);
	/** 返ってきた品に置き換える。無かった品は足す */
	const merge = useCallback(
		(items: readonly MenuItem[]) => {
			const fresh = new Map(items.map((item) => [item.id, item]));
			change((detail) => ({
				...detail,
				items: [
					...detail.items.map((item) => fresh.get(item.id) ?? item),
					...items.filter((item) => !detail.items.some((known) => known.id === item.id)),
				],
			}));
			void client.invalidateQueries({ queryKey: keys.list(store.id) });
		},
		[change, client, store.id],
	);

	const setStock = useCallback(
		async (items: readonly MenuItem[], state: StockState, isUndo = false) => {
			const ids = new Set(items.map((item) => item.id));
			const paint = (stockOf: (item: MenuItem) => StockState) =>
				change((detail) => ({
					...detail,
					items: detail.items.map((item) => (ids.has(item.id) ? { ...item, stock: stockOf(item) } : item)),
				}));
			paint(() => state);
			const before = new Map(items.map((item) => [item.id, item.stock]));
			const revert = () => paint((item) => before.get(item.id) ?? item.stock);
			if (!isDemo) {
				const result = await write<ItemsResult>("POST", "/menu-items/stock", { itemIds: [...ids], state });
				if (!result.ok) return revert();
				merge(result.data.items);
			}
			if (isUndo) return;
			const name = items.length === 1 ? items[0].name : t("nItems", { n: items.length });
			const message = { available: "backInStock", today: "soldOutToday", until_back: "soldOutUntil" } as const;
			showToast({
				message: t(message[state], { name }),
				action: {
					label: t("undo"),
					onPress: () => {
						for (const previous of new Set(before.values())) {
							const group = items.filter((item) => item.stock === previous);
							void setStock(
								group.map((item) => ({ ...item, stock: state })),
								previous,
								true,
							);
						}
					},
				},
			});
		},
		[change, isDemo, merge, t, write],
	);

	/** 品を直す。message を付けると «元に戻す» つきの知らせを出す */
	const saveItems = useCallback(
		async (edits: readonly ItemEdit[], message?: string, quietCodes?: readonly string[]) => {
			const result = await write<ItemsResult>(
				"PATCH",
				"/menu-items",
				{ items: edits.map(({ item, set }) => ({ id: item.id, lockNo: item.lockNo, set })) },
				quietCodes,
			);
			if (!result.ok) {
				void reload();
				return result;
			}
			const removed = new Set(edits.filter(({ set }) => set.isDeleted).map(({ item }) => item.id));
			if (removed.size > 0)
				change((detail) => ({ ...detail, items: detail.items.filter((item) => !removed.has(item.id)) }));
			merge(result.data.items);
			if (message) {
				showToast({
					message,
					action: {
						label: t("undo"),
						onPress: () => {
							// 戻すときは版を見ない。直後に押すものなので、自分の直しを自分で消すだけになる
							const items = edits.map(({ item, set }) => ({ id: item.id, set: previousValues(item, set) }));
							void write<ItemsResult>("PATCH", "/menu-items", { items }).then(
								(undone) => undone.ok && merge(undone.data.items),
							);
						},
					},
				});
			}
			return result;
		},
		[change, merge, reload, t, write],
	);

	const addItems = useCallback(
		async (items: readonly NewMenuItem[], quietCodes?: readonly string[]) => {
			const result = await write<ItemsResult>("POST", `/menus/${menuId}/items`, { items }, quietCodes);
			if (result.ok) merge(result.data.items);
			return result;
		},
		[menuId, merge, write],
	);

	const sections = {
		add: async (name: string) => {
			const id = crypto.randomUUID();
			const result = await write<MenuSection>("POST", `/menus/${menuId}/sections`, { id, name });
			if (result.ok) change((detail) => ({ ...detail, sections: [...detail.sections, result.data] }));
			return result;
		},
		update: async (id: string, set: { name?: string; translations?: MenuSection["translations"] }) => {
			const result = await write<MenuSection>("PATCH", `/menus/${menuId}/sections/${id}`, set);
			if (result.ok)
				change((detail) => ({
					...detail,
					sections: detail.sections.map((section) => (section.id === id ? result.data : section)),
				}));
			return result;
		},
		remove: async (section: MenuSection) => {
			const result = await write("DELETE", `/menus/${menuId}/sections/${section.id}`);
			if (!result.ok) return;
			change((detail) => ({
				...detail,
				sections: detail.sections.filter((row) => row.id !== section.id),
				items: detail.items.map((item) => (item.sectionId === section.id ? { ...item, sectionId: null } : item)),
			}));
			showToast({ message: t("sectionRemoved", { name: section.name }) });
		},
	};

	/** 続けて動かしても、押した順に 1 つずつ送る（追い越すと、最後に見えていた並びと違う並びが残る） */
	const queue = useRef<Promise<unknown>>(Promise.resolve());
	const saveLayout = useCallback(
		(layout: LayoutInput) => {
			change((detail) => applyLayout(detail, layout));
			queue.current = queue.current.then(async () => {
				const result = await write("PUT", `/menus/${menuId}/layout`, layout);
				if (!result.ok) await reload();
			});
			return queue.current;
		},
		[change, menuId, reload, write],
	);

	/** ほかの人が直した後の、いまの品。消されていれば null */
	const latest = useCallback(
		async (itemId: string) => {
			await reload();
			return client.getQueryData<MenuDetail>(key)?.items.find((item) => item.id === itemId) ?? null;
		},
		[client, key, reload],
	);

	return { setStock, saveItems, addItems, sections, saveLayout, latest, isBusy };
}

export function applyLayout(detail: MenuDetail, { sectionIds, groups }: LayoutInput): MenuDetail {
	const sectionOrder = new Map(sectionIds?.map((id, index) => [id, index]));
	const places = new Map(
		groups?.flatMap((group) =>
			group.itemIds.map((id, index) => [id, { sectionId: group.sectionId, sortOrder: index }] as const),
		),
	);
	return {
		...detail,
		sections: detail.sections.map((section) => ({
			...section,
			sortOrder: sectionOrder.get(section.id) ?? section.sortOrder,
		})),
		items: detail.items.map((item) => ({ ...item, ...places.get(item.id) })),
	};
}
