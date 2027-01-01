/**
 * #2246 店舗の料理の読み書き。料理の一覧（GET menu-items）を 1 回で受け取り、画面はその中だけで
 * 検索・絞り込み・並べ替えを行う。
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useMemo, useRef } from "react";
import type { ItemsResult, LayoutInput, MenuCatalog, MenuItemChange, NewMenuItem } from "@shared/contracts/menus";
import type { MenuItem, MenuSection } from "@shared/domain/menu";
import { toServiceTime } from "@shared/domain/serviceDate";
import { apiFetch, storePath } from "../../lib/api";
import { useT, type Translate } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { showToast } from "../../ui";
import { useWrite } from "../photos/useWrite";
import { DEMO_CATALOG } from "./demo";
import { menuMessages } from "./messages";
import { stockAfterAll, stockChoiceOf, stockStepsTo, type StockChoice, type StockStep } from "./serving";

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

/** デモの料理。営業日は、画面を開いた日とする */
const demoCatalog = (store: { timeZone: string; dayEndHour: number }): MenuCatalog => ({
	...DEMO_CATALOG,
	serviceDate: toServiceTime(new Date(), store.timeZone, store.dayEndHour).serviceDate,
});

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
		queryFn: ({ signal }) => (isDemo ? demoCatalog(store) : apiFetch(storePath(store.id, "/menu-items"), { signal })),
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

const nameOf = (items: readonly MenuItem[], t: Translate<keyof (typeof menuMessages)["ja"]>): string =>
	items.length === 1 ? items[0].name : t("nItems", { n: items.length });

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

	/** 販売状況を変更する。操作が 2 回になる料理（ランチだけ → ディナーだけ）も、結果は 1 回で表示する */
	const setStock = useCallback(
		async (items: readonly MenuItem[], choice: StockChoice, { isUndo = false }: { isUndo?: boolean } = {}) => {
			const stepsOf = new Map(items.map((item) => [item.id, stockStepsTo(choice, item)]));
			const changed = items.map((item) => ({ ...item, ...stockAfterAll(item, stepsOf.get(item.id)!) }));
			const paint = (next: readonly MenuItem[]) => {
				const stocks = new Map(next.map(({ id, stock, soldOutSlots }) => [id, { stock, soldOutSlots }]));
				change((catalog) => ({
					...catalog,
					items: catalog.items.map((item) => (stocks.has(item.id) ? { ...item, ...stocks.get(item.id) } : item)),
				}));
			};
			paint(changed);
			if (!isDemo) {
				const groups = new Map<string, { steps: readonly StockStep[]; itemIds: string[] }>();
				for (const { id } of items) {
					const steps = stepsOf.get(id)!;
					const key = JSON.stringify(steps);
					groups.set(key, { steps, itemIds: [...(groups.get(key)?.itemIds ?? []), id] });
				}
				/** できなかった操作と、現在の販売状況。複数の料理の状態が異なる場合は、状態を書かない */
				const failedText = (step: StockStep, isStarted: boolean): string => {
					const name = nameOf(items, t);
					if (isStarted) return t("stockFailed_partly", { name });
					const states = new Set(items.map((item) => (stockChoiceOf(item) === "available" ? "available" : "soldOut")));
					const state = states.size === 1 ? t(`stockStill_${[...states][0]}`) : t("stockStill_mixed");
					return t(step.state === "available" ? "stockFailed_available" : "stockFailed_soldOut", { name, state });
				};
				let isStarted = false;
				for (const { steps, itemIds } of groups.values()) {
					let saved: readonly MenuItem[] = [];
					for (const step of steps) {
						const body = { itemIds, ...step };
						const failed = failedText(step, isStarted);
						const result = await write<ItemsResult>("POST", "/menu-items/stock", body, [], failed);
						if (!result.ok) {
							paint(items);
							// 途中まで保存した場合は、保存されている状態を読み直す
							if (isStarted) void reload();
							return;
						}
						isStarted = true;
						saved = result.data.items;
					}
					merge(saved);
				}
			}
			if (isUndo) return;
			const name = nameOf(items, t);
			showToast({
				message: t(`stockChanged_${choice}`, { name }),
				action: {
					label: t("undo"),
					onPress: () => {
						const groups = new Map<StockChoice, MenuItem[]>();
						items.forEach((item, index) => {
							const before = stockChoiceOf(item);
							groups.set(before, [...(groups.get(before) ?? []), changed[index]]);
						});
						for (const [before, rows] of groups) void setStock(rows, before, { isUndo: true });
					},
				},
			});
		},
		[change, isDemo, merge, reload, t, write],
	);

	/** 料理を変更する。message を渡すと «元に戻す» の付いた通知を表示する。保存の結果を含める場合は関数で渡す */
	const saveItems = useCallback(
		async (
			edits: readonly ItemEdit[],
			message?: string | ((result: ItemsResult) => string),
			quietCodes?: readonly string[],
			/** できなかったことと、その結果の文 */
			failed?: string,
		) => {
			const result = await write<ItemsResult>(
				"PATCH",
				"/menu-items",
				{ items: edits.map(({ item, set }) => ({ id: item.id, lockNo: item.lockNo, set })) },
				quietCodes,
				failed,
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
					message: typeof message === "string" ? message : message(result.data),
					action: {
						label: t("undo"),
						onPress: () => {
							// 取り消しは直後の操作で、自分の変更だけを戻す。版（lockNo）は確認しない
							const items = edits.map(({ item, set }) => ({ id: item.id, set: previousValues(item, set) }));
							const name = nameOf(
								edits.map(({ item }) => item),
								t,
							);
							const undoFailed = t(removed.size > 0 ? "undoRemoveFailed" : "undoFailed", { name });
							void write<ItemsResult>("PATCH", "/menu-items", { items }, [], undoFailed).then(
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
		async (items: readonly NewMenuItem[], quietCodes?: readonly string[], failed?: string) => {
			const result = await write<ItemsResult>("POST", "/menu-items", { items }, quietCodes, failed);
			if (result.ok) merge(result.data.items);
			return result;
		},
		[merge, write],
	);
	/** 複製は非公開で、元の料理の直後に入る */
	const copyItem = useCallback(
		async (item: MenuItem) => {
			const items = [{ sourceId: item.id, id: crypto.randomUUID() }];
			const failed = t("copyFailed", { name: item.name });
			const result = await write<ItemsResult>("POST", "/menu-items/copy", { items }, [], failed);
			if (!result.ok) return null;
			await reload();
			return result.data.items.find(({ id }) => id === items[0].id) ?? null;
		},
		[reload, t, write],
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
