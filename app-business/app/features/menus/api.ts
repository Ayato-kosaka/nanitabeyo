/**
 * #2246 店舗の料理の読み書き。料理の一覧（GET menu-items）を 1 回で受け取り、画面はその中だけで
 * 検索・絞り込み・並べ替えを行う。
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useMemo, useRef } from "react";
import type { ItemsResult, LayoutInput, MenuCatalog, MenuItemChange, NewMenuItem } from "@shared/contracts/menus";
import {
	stockColumns,
	stockOf,
	type MenuItem,
	type MenuSection,
	type ServingSlot,
	type StockState,
} from "@shared/domain/menu";
import { apiFetch, storePath } from "../../lib/api";
import { useT } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { showToast } from "../../ui";
import { useWrite } from "../photos/useWrite";
import { DEMO_CATALOG } from "./demo";
import { menuMessages } from "./messages";

/** 料理と見出しを編集できるか。共用の端末では売り切れだけとする（変更のたびに店長の番号が必要になるため） */
export function useMenuAccess() {
	const { can, canPress, isDemo, isSharedDevice } = useStore();
	return {
		canEdit: can("menu:write") && !isSharedDevice,
		canMarkSoldOut: canPress("menu:sold_out"),
		isDemo,
	};
}

export const menuKeys = {
	all: (storeId: string) => ["menus", storeId] as const,
	catalog: (storeId: string) => ["menus", storeId, "catalog"] as const,
	deleted: (storeId: string) => ["menus", storeId, "deleted"] as const,
	posts: (storeId: string, itemId: string) => ["menus", storeId, "posts", itemId] as const,
};

/** 動画の変換中だけ、完了を確認するために読み直す間隔 */
const CONVERTING_REFETCH_MS = 15_000;
export const isConverting = (item: Pick<MenuItem, "media">) =>
	item.media.some((media) => media.video?.status === "processing");

export function useMenuCatalog() {
	const { store, isDemo } = useStore();
	return useQuery<MenuCatalog>({
		queryKey: menuKeys.catalog(store.id),
		// デモの店舗はこの端末の中だけで動く。設定した売り切れが、読み直しで消えないようにする
		staleTime: isDemo ? Number.POSITIVE_INFINITY : undefined,
		refetchInterval: ({ state }) => (state.data?.items.some(isConverting) ? CONVERTING_REFETCH_MS : false),
		queryFn: ({ signal }) => (isDemo ? DEMO_CATALOG : apiFetch(storePath(store.id, "/menu-items"), { signal })),
	});
}

/** 変更する前の値。そのまま送信すれば、変更前の状態に戻る */
export function previousValues(item: MenuItem, set: MenuItemChange): MenuItemChange {
	const before: MenuItemChange = {
		sectionId: item.sectionId,
		name: item.name,
		description: item.description,
		priceAmount: item.priceAmount,
		lunchPriceAmount: item.lunchPriceAmount,
		takeoutPriceAmount: item.takeoutPriceAmount,
		deliveryPriceAmount: item.deliveryPriceAmount,
		priceIncludesTax: item.priceIncludesTax,
		isAlcohol: item.isAlcohol,
		priceNote: item.priceNote,
		media: item.media.map(({ id }) => ({ id })),
		allergenStatus: item.allergenStatus,
		allergens: [...item.allergens] as MenuItemChange["allergens"],
		mayContain: [...item.mayContain] as MenuItemChange["mayContain"],
		labels: [...item.labels],
		isSignature: item.isSignature,
		isPublished: item.isPublished,
		listedFrom: item.listedFrom,
		listedUntil: item.listedUntil,
		servingSlots: [...item.servingSlots],
		serveFromMinute: item.serveFromMinute,
		serveUntilMinute: item.serveUntilMinute,
		translations: item.translations,
		dishCategoryId: item.dishCategory?.id ?? null,
		options: [...item.options],
		isDeleted: false,
	};
	const changed = Object.keys(set);
	// 削除すると非公開になる。取り消しでは、公開の状態も一緒に戻す
	if (set.isDeleted) changed.push("isPublished");
	return Object.fromEntries(Object.entries(before).filter(([key]) => changed.includes(key))) as MenuItemChange;
}

type Stock = Pick<MenuItem, "stock" | "soldOutSlots">;
/** 保存した後の売り切れの表示。日付は比較にだけ使うため、固定の値でよい */
const DAY = "2000-01-01";
export const stockAfter = (
	item: Stock & Pick<MenuItem, "servingSlots">,
	state: StockState,
	slot: ServingSlot | null,
): Stock => {
	const kept = (one: ServingSlot) => (item.soldOutSlots.includes(one) ? DAY : null);
	const {
		isAvailable,
		lunchSoldOutOn = kept("lunch"),
		dinnerSoldOutOn = kept("dinner"),
	} = stockColumns(state, DAY, slot);
	return stockOf({ isAvailable, lunchSoldOutOn, dinnerSoldOutOn, servingSlots: item.servingSlots }, DAY);
};
/** after の状態から before に戻すために送信する値。昼だけ・夜だけの売り切れに戻す場合は、時間帯を付けて送信する */
export const undoStock = (before: Stock, after: Stock): { state: StockState; slot: ServingSlot | null } => {
	const [soldOut, ...others] = before.soldOutSlots;
	if (before.stock !== "available" || !soldOut || others.length > 0) return { state: before.stock, slot: null };
	const other = soldOut === "lunch" ? "dinner" : "lunch";
	return after.soldOutSlots.includes(other) ? { state: "available", slot: other } : { state: "today", slot: soldOut };
};

type StockOptions = {
	/** 変更する時間帯。null は昼と夜の両方 */ slot?: ServingSlot | null;
	isUndo?: boolean;
};

export type ItemEdit = { item: MenuItem; set: MenuItemChange };

/** 料理と見出しの操作。売り切れと並べ替えは画面を先に変え、保存できなければ戻す */
export function useMenuEditor() {
	const t = useT(menuMessages);
	const { store, isDemo } = useStore();
	const client = useQueryClient();
	const { write, isBusy } = useWrite();
	const key = useMemo(() => menuKeys.catalog(store.id), [store.id]);

	const change = useCallback(
		(update: (catalog: MenuCatalog) => MenuCatalog) =>
			client.setQueryData<MenuCatalog>(key, (catalog) => catalog && update(catalog)),
		[client, key],
	);
	const reload = useCallback(() => client.invalidateQueries({ queryKey: key }), [client, key]);
	/** 保存後の料理に置き換える。一覧に無い料理は追加する */
	const merge = useCallback(
		(items: readonly MenuItem[]) => {
			const fresh = new Map(items.map((item) => [item.id, item]));
			change((catalog) => ({
				...catalog,
				items: [
					...catalog.items.map((item) => fresh.get(item.id) ?? item),
					...items.filter((item) => !catalog.items.some((known) => known.id === item.id)),
				],
			}));
		},
		[change],
	);

	const setStock = useCallback(
		async (items: readonly MenuItem[], state: StockState, { slot = null, isUndo = false }: StockOptions = {}) => {
			const ids = new Set(items.map((item) => item.id));
			const paint = (next: (item: MenuItem) => Stock) =>
				change((catalog) => ({
					...catalog,
					items: catalog.items.map((item) => (ids.has(item.id) ? { ...item, ...next(item) } : item)),
				}));
			paint((item) => stockAfter(item, state, slot));
			const before = new Map(items.map((item) => [item.id, item]));
			const revert = () =>
				paint((item) => {
					const { stock, soldOutSlots } = before.get(item.id) ?? item;
					return { stock, soldOutSlots };
				});
			if (!isDemo) {
				const result = await write<ItemsResult>("POST", "/menu-items/stock", { itemIds: [...ids], state, slot });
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
						const groups = new Map<string, [ReturnType<typeof undoStock>, MenuItem[]]>();
						for (const item of items) {
							const changed = { ...item, ...stockAfter(item, state, slot) };
							const undo = undoStock(item, changed);
							const key = JSON.stringify(undo);
							groups.set(key, [undo, [...(groups.get(key)?.[1] ?? []), changed]]);
						}
						for (const [undo, changed] of groups.values())
							void setStock(changed, undo.state, { slot: undo.slot, isUndo: true });
					},
				},
			});
		},
		[change, isDemo, merge, t, write],
	);

	/** 料理を変更する。message を渡すと «元に戻す» の付いた通知を表示する */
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
			if (removed.size > 0) {
				change((catalog) => ({ ...catalog, items: catalog.items.filter((item) => !removed.has(item.id)) }));
				void client.invalidateQueries({ queryKey: menuKeys.deleted(store.id) });
			}
			merge(result.data.items);
			if (message) {
				showToast({
					message,
					action: {
						label: t("undo"),
						onPress: () => {
							// 取り消しは直後の操作で、自分の変更だけを戻す。版（lockNo）は確認しない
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
		[change, client, merge, reload, store.id, t, write],
	);

	const addItems = useCallback(
		async (items: readonly NewMenuItem[], quietCodes?: readonly string[]) => {
			const result = await write<ItemsResult>("POST", "/menu-items", { items }, quietCodes);
			if (result.ok) merge(result.data.items);
			return result;
		},
		[merge, write],
	);
	/** 複製は非公開で、元の料理の直後に入る */
	const copyItem = useCallback(
		async (item: MenuItem) => {
			const items = [{ sourceId: item.id, id: crypto.randomUUID() }];
			const result = await write<ItemsResult>("POST", "/menu-items/copy", { items });
			if (!result.ok) return null;
			await reload();
			return result.data.items.find(({ id }) => id === items[0].id) ?? null;
		},
		[reload, write],
	);

	const restoreItem = async (id: string) => {
		const result = await write<ItemsResult>("PATCH", "/menu-items", { items: [{ id, set: { isDeleted: false } }] });
		if (result.ok) merge(result.data.items);
		return result.ok;
	};

	const sections = {
		add: async (name: string) => {
			const id = crypto.randomUUID();
			const result = await write<MenuSection>("POST", "/menu-sections", { id, name });
			if (result.ok) change((catalog) => ({ ...catalog, sections: [...catalog.sections, result.data] }));
			return result;
		},
		update: async (id: string, set: { name?: string; translations?: MenuSection["translations"] }) => {
			const result = await write<MenuSection>("PATCH", `/menu-sections/${id}`, set);
			if (result.ok)
				change((catalog) => ({
					...catalog,
					sections: catalog.sections.map((section) => (section.id === id ? result.data : section)),
				}));
			return result;
		},
		remove: async (section: MenuSection) => {
			const result = await write("DELETE", `/menu-sections/${section.id}`);
			if (!result.ok) return;
			change((catalog) => ({
				...catalog,
				sections: catalog.sections.filter((row) => row.id !== section.id),
				items: catalog.items.map((item) => (item.sectionId === section.id ? { ...item, sectionId: null } : item)),
			}));
			showToast({ message: t("sectionRemoved", { name: section.name }) });
		},
	};

	/** 続けて並べ替えても、操作した順に 1 件ずつ送信する（順序が入れ替わると、画面と異なる並びが保存される） */
	const queue = useRef<Promise<unknown>>(Promise.resolve());
	const saveLayout = useCallback(
		(layout: LayoutInput) => {
			change((catalog) => applyLayout(catalog, layout));
			queue.current = queue.current.then(async () => {
				const result = await write("PUT", "/menu-items/layout", layout);
				if (!result.ok) await reload();
			});
			return queue.current;
		},
		[change, reload, write],
	);

	/** ほかの担当者が変更した後の料理。削除されていれば null */
	const latest = useCallback(
		async (itemId: string) => {
			await reload();
			return client.getQueryData<MenuCatalog>(key)?.items.find((item) => item.id === itemId) ?? null;
		},
		[client, key, reload],
	);

	return { setStock, saveItems, addItems, copyItem, restoreItem, sections, saveLayout, latest, reload, isBusy };
}
export type MenuEditor = ReturnType<typeof useMenuEditor>;

export function applyLayout<T extends Pick<MenuCatalog, "sections" | "items">>(
	catalog: T,
	{ sectionIds, groups }: LayoutInput,
): T {
	const sectionOrder = new Map(sectionIds?.map((id, index) => [id, index]));
	const places = new Map(
		groups?.flatMap((group) =>
			group.itemIds.map((id, index) => [id, { sectionId: group.sectionId, sortOrder: index }] as const),
		),
	);
	return {
		...catalog,
		sections: catalog.sections.map((section) => ({
			...section,
			sortOrder: sectionOrder.get(section.id) ?? section.sortOrder,
		})),
		items: catalog.items.map((item) => ({ ...item, ...places.get(item.id) })),
	};
}
