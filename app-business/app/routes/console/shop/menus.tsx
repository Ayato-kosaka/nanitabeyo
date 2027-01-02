import type { MenuCatalog } from "@shared/contracts/menus";
import { EXPORT_PERMISSIONS } from "@shared/contracts/exports";
import { groupItems, type MenuItem, type MenuSection } from "@shared/domain/menu";
import { MoreHorizontal } from "lucide-react";
import { useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router";
import { ExportDialog } from "../../../features/exports/ExportDialog";
import { useMenuAccess, useMenuCatalog, useMenuEditor } from "../../../features/menus/api";
import { BulkBar } from "../../../features/menus/BulkBar";
import { BulkTranslateDialog } from "../../../features/menus/BulkTranslateDialog";
import { matchesFilters, parseFilters, type Filter } from "../../../features/menus/catalog";
import { DeletedItemsSheet } from "../../../features/menus/DeletedItemsSheet";
import { columnsOf, DishRow, type RowActions } from "../../../features/menus/DishRow";
import { ListCounts } from "../../../features/menus/ListCounts";
import { ListFilters } from "../../../features/menus/ListFilters";
import { listMessages } from "../../../features/menus/listMessages";
import { keepListPlace, restoreListPlace, showRow } from "../../../features/menus/listPlace";
import { menuMessages } from "../../../features/menus/messages";
import { PANEL } from "../../../features/menus/Panel";
import { PausedNotice } from "../../../features/menus/PausedNotice";
import { PriceTable } from "../../../features/menus/PriceTable";
import { ReorderList } from "../../../features/menus/ReorderList";
import { SectionDialog } from "../../../features/menus/SectionDialog";
import type { StockContext } from "../../../features/menus/StockMenu";
import { backAtText, matchesSearch, searchKey } from "../../../features/menus/text";
import { LINK_ACCENT, LINK_TEXT } from "../../../features/menus/tone";
import { cx } from "../../../lib/cx";
import { useT } from "../../../lib/i18n";
import { useStore } from "../../../lib/store";
import { useNow } from "../../../offline";
import {
	Button,
	EmptyState,
	ErrorState,
	IconButton,
	LinkButton,
	Menu,
	Notice,
	Page,
	showToast,
	SkeletonRows,
	type MenuItem as Operation,
} from "../../../ui";

type Mode = "list" | "reorder" | "prices";
type Panel = { kind: "section"; section: MenuSection | null } | { kind: "translate" | "deleted" | "export" };
/** 直前に登録・保存・複製した料理の行を示す時間 */
const MARK_MS = 6000;

/** 料理の一覧。見出しごとに並べ、検索・絞り込み・一括の操作・並べ替えを 1 画面で行う */
export default function MenusScreen() {
	const t = useT(menuMessages);
	const { store } = useStore();
	const { isDemo } = useMenuAccess();
	const { data: catalog, error, refetch } = useMenuCatalog();
	if (catalog?.isLinked) return <Dishes catalog={catalog} />;
	return (
		<Page title={t("title")} isDemo={isDemo}>
			{catalog ? (
				<EmptyState
					title={t("notLinkedTitle")}
					body={t("notLinkedBody")}
					action={<LinkButton to={`/app/${store.id}/verify`}>{t("toVerify")}</LinkButton>}
				/>
			) : error ? (
				<ErrorState error={error} onRetry={() => void refetch()} />
			) : (
				<SkeletonRows count={10} />
			)}
		</Page>
	);
}

function Dishes({ catalog }: { catalog: MenuCatalog }) {
	const t = useT(listMessages);
	const common = useT(menuMessages);
	const { store, can } = useStore();
	const navigate = useNavigate();
	const location = useLocation();
	const { canEdit, canMarkSoldOut, isDemo } = useMenuAccess();
	const editor = useMenuEditor();
	const { sections, items, serviceDate, canPublish, pausedSlots } = catalog;
	const backAt = backAtText(serviceDate, useNow(), store, common);
	const context = useMemo<StockContext>(
		() => ({ serviceDate, canPublish, pausedSlots, backAt }),
		[serviceDate, canPublish, pausedSlots, backAt],
	);
	const [params, setParams] = useSearchParams();
	const [mode, setMode] = useState<Mode>("list");
	const [panel, setPanel] = useState<Panel | null>(null);
	const [isSelecting, setIsSelecting] = useState(false);
	const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
	const [markedId, setMarkedId] = useState<string | null>(null);

	// 絞り込みと検索は URL に置く。編集画面から戻ったときと、再読み込みの後も同じ表示になる
	const rawFilters = params.get("filter");
	const filters = useMemo(() => parseFilters(rawFilters), [rawFilters]);
	const text = params.get("q") ?? "";
	const setParam = (key: "filter" | "q", value: string) =>
		setParams(
			(current) => {
				const next = new URLSearchParams(current);
				if (value === "") next.delete(key);
				else next.set(key, value);
				return next;
			},
			{ replace: true },
		);
	const setFilters = (next: readonly Filter[]) => setParam("filter", next.join(","));
	// 入力した文字を先に表示し、一覧は後から更新する（料理が多い店舗で、1 文字ごとに入力を待たせない）
	const key = searchKey(useDeferredValue(text));
	const shown = useMemo(
		() => items.filter((item) => matchesFilters(item, filters, serviceDate) && matchesSearch(item, key)),
		[items, filters, key, serviceDate],
	);
	const groups = useMemo(() => groupItems(sections, shown), [sections, shown]);
	const isNarrowed = filters.length > 0 || key !== "";
	const clearFilters = () =>
		setParams(
			(current) => {
				const next = new URLSearchParams(current);
				next.delete("filter");
				next.delete("q");
				return next;
			},
			{ replace: true },
		);
	/** 営業日が変わると自動で販売中に戻る料理があるか。戻る時点は同じため、行ごとには繰り返さない */
	const hasTodayStock = shown.some(({ stock, soldOutSlots }) => stock !== "until_back" && soldOutSlots.length > 0);
	const chosen = items.filter((item) => selected.has(item.id));

	const { search } = location;
	useLayoutEffect(() => {
		setMarkedId(restoreListPlace(store.id, search));
		// eslint-disable-next-line react-hooks/exhaustive-deps -- 画面を開いた時の 1 回だけ
	}, []);
	useEffect(() => {
		if (!markedId) return;
		showRow(markedId);
		const timer = setTimeout(() => setMarkedId(null), MARK_MS);
		return () => clearTimeout(timer);
	}, [markedId]);

	const base = `/app/${store.id}/menus`;
	const go = (path: string) => {
		keepListPlace(store.id, search);
		void navigate(`${base}/${path}`);
	};
	/** 行に渡す操作。行の再描画を防ぐため、関数そのものは変えず、中から最新の処理を参照する */
	const handlers: RowActions = {
		open: (item) => go(item.id),
		toggle: (id) =>
			setSelected((current) => {
				const next = new Set(current);
				if (!next.delete(id)) next.add(id);
				return next;
			}),
		stock: (item, choice) => void editor.setStock([item], choice),
		publish: (item) => {
			// 料理の種類が未確定のままでは公開できない。決定する画面を開く
			if (!item.isPublished && !item.dishCategory) {
				showToast({ message: common("needCategory") });
				return go(item.id);
			}
			const message = t(item.isPublished ? "itemUnpublished" : "itemPublished", { name: item.name });
			void editor.saveItems([{ item, set: { isPublished: !item.isPublished } }], message);
		},
		copy: (item) =>
			void editor.copyItem(item).then((copied) => {
				if (!copied) return;
				showToast({ message: common("copied", { name: item.name }) });
				setMarkedId(copied.id);
			}),
		remove: (item) =>
			void editor.saveItems(
				[{ item, set: { isDeleted: true } }],
				common("itemRemoved", { name: item.name }),
				undefined,
				common("removeFailed", { name: item.name }),
			),
	};
	const latest = useRef(handlers);
	latest.current = handlers;
	const [actions] = useState<RowActions>(() => ({
		open: (item) => latest.current.open(item),
		toggle: (id) => latest.current.toggle(id),
		stock: (item, choice) => latest.current.stock(item, choice),
		publish: (item) => latest.current.publish(item),
		copy: (item) => latest.current.copy(item),
		remove: (item) => latest.current.remove(item),
	}));

	const clearSelection = () => {
		setSelected(new Set());
		setIsSelecting(false);
	};
	const select = (targets: readonly MenuItem[], isOn: boolean) =>
		setSelected((current) => {
			const next = new Set(current);
			for (const { id } of targets) {
				if (isOn) next.add(id);
				else next.delete(id);
			}
			return next;
		});

	const isList = mode === "list";
	const hasRows = items.length > 0 || sections.length > 0;
	const operations: { items: Operation[] }[] = [
		{
			items: [
				{ key: "section", label: t("addSection"), onSelect: () => setPanel({ kind: "section", section: null }) },
				...(items.length + sections.length > 1
					? [{ key: "reorder", label: t("reorder"), onSelect: () => setMode("reorder") }]
					: []),
				...(items.length > 0 ? [{ key: "prices", label: t("pricesMode"), onSelect: () => setMode("prices") }] : []),
			],
		},
		{
			items: [
				...(items.length > 0
					? [{ key: "translate", label: t("bulkTranslate"), onSelect: () => setPanel({ kind: "translate" }) }]
					: []),
				...(items.length > 0 && can(EXPORT_PERMISSIONS.menus)
					? [{ key: "export", label: t("exportItems"), onSelect: () => setPanel({ kind: "export" }) }]
					: []),
				{ key: "deleted", label: t("deletedItems"), onSelect: () => setPanel({ kind: "deleted" }) },
			],
		},
	];
	const importItems = () => go("import");
	const addItem = (sectionId?: string) => go(sectionId ? `new?section=${sectionId}` : "new");
	return (
		<Page
			title={common("title")}
			isDemo={isDemo}
			lead={isDemo ? common("demoNote") : undefined}
			actions={
				canEdit &&
				(mode === "reorder" ? (
					<Button variant="primary" onClick={() => setMode("list")}>
						{t("reorderDone")}
					</Button>
				) : (
					isList && (
						<>
							{hasRows && (
								<>
									<Button className="max-md:!px-2.5" onClick={importItems}>
										{t("importItems")}
									</Button>
									<Button variant="primary" className="max-md:!px-2.5" onClick={() => addItem()}>
										{t("addItem")}
									</Button>
								</>
							)}
							<Menu
								label={t("more")}
								align="end"
								groups={operations}
								trigger={
									<IconButton label={t("more")} isBordered>
										<MoreHorizontal aria-hidden className="size-5" />
									</IconButton>
								}
							/>
						</>
					)
				))
			}>
			<div className={cx("@container flex flex-col gap-4", chosen.length > 0 && "pb-16")}>
				{!canPublish && canEdit && (
					<Notice tone="warn" action={<LinkButton to={`/app/${store.id}/verify`}>{common("toVerify")}</LinkButton>}>
						{common("notVerified")}
					</Notice>
				)}
				<PausedNotice pausedSlots={pausedSlots} />
				{mode === "reorder" ? (
					<>
						<p className="text-body text-ink-3">{t("reorderHint")}</p>
						<ReorderList catalog={catalog} editor={editor} />
					</>
				) : mode === "prices" ? (
					<PriceTable catalog={catalog} items={shown} editor={editor} onDone={() => setMode("list")} />
				) : !hasRows ? (
					<EmptyState
						title={t("emptyTitle")}
						body={t(canEdit ? "emptyBody" : "emptyRead")}
						action={
							canEdit && (
								<div className="flex flex-wrap justify-center gap-2">
									<Button variant="primary" onClick={() => addItem()}>
										{t("addItem")}
									</Button>
									<Button onClick={importItems}>{t("importItems")}</Button>
								</div>
							)
						}
					/>
				) : (
					<>
						{canEdit && items.length > 0 && <ListCounts items={items} />}
						<section aria-label={t("listLabel")} className={cx(PANEL, "min-w-0 overflow-clip")}>
							<ListFilters
								items={items}
								serviceDate={serviceDate}
								text={text}
								filters={filters}
								onText={(value) => setParam("q", value)}
								onFilters={setFilters}
								action={
									canEdit &&
									items.length > 1 && (
										<Button
											className="shrink-0 @min-[840px]:hidden"
											aria-label={isSelecting ? t("selectNone") : undefined}
											onClick={() => (isSelecting ? clearSelection() : setIsSelecting(true))}>
											{t(isSelecting ? "selectOff" : "select")}
										</Button>
									)
								}
							/>
							{shown.length > 0 && (isNarrowed || hasTodayStock) && (
								<div className="flex flex-wrap items-center gap-x-4 gap-y-0.5 border-b border-line px-[18px] py-2 text-note text-ink-3 max-md:px-4">
									<p role="status" className={cx("empty:hidden", filters.length > 0 && "text-ink-2")}>
										{isNarrowed &&
											(filters.length > 0
												? t("matchedIn", {
														list: filters.map((filter) => t(`filter_${filter}`)).join("・"),
														n: shown.length,
													})
												: t("matched", { n: shown.length }))}
									</p>
									{/* 条件のボタンは横に送る行に並び、幅の狭い画面では、選択中の条件が見えないことがある */}
									{isNarrowed && (
										<button
											type="button"
											onClick={clearFilters}
											className={cx("-my-2 min-h-tap font-semibold hover-fine:underline", LINK_TEXT)}>
											{t("clearFilter")}
										</button>
									)}
									{hasTodayStock && <p>{t("stockBack", { at: backAt })}</p>}
								</div>
							)}
							{shown.length > 0 && (
								<div
									className={cx(
										"hidden items-center border-b border-line px-[18px] py-2 text-sub font-semibold text-ink-3 @min-[840px]:grid",
										columnsOf(canEdit),
									)}>
									{canEdit && (
										<SelectAll
											label={t("selectAll", { n: shown.length })}
											items={shown}
											selected={selected}
											onSelect={select}
										/>
									)}
									<span className="col-span-2">{t("columnDish")}</span>
									<span className="text-right">{t("columnPrice")}</span>
									<span>{t("columnSlots")}</span>
									<span>{t("columnListing")}</span>
									<span>{t("columnStock")}</span>
								</div>
							)}
							{/* 幅の狭い画面では列の見出しを表示しないため、選択中だけ «すべて選択» の行を表示する */}
							{isSelecting && shown.length > 0 && (
								<SelectAll
									isLabelShown
									label={t("selectAll", { n: shown.length })}
									items={shown}
									selected={selected}
									onSelect={select}
									className="min-h-tap gap-3 border-b border-line px-[18px] max-md:px-4 @min-[840px]:hidden"
								/>
							)}
							{isNarrowed && shown.length === 0 ? (
								<EmptyState
									title={t("noMatch")}
									action={<Button onClick={clearFilters}>{t("clearFilter")}</Button>}
								/>
							) : (
								groups.map(
									(group) =>
										// 絞り込み中は、該当する料理の無い見出しを表示しない
										(group.items.length > 0 || (group.section && !isNarrowed)) && (
											<section key={group.section?.id ?? "none"} className="border-b border-line last:border-b-0">
												{(group.section || sections.length > 0) && (
													<GroupHeader
														section={group.section}
														items={group.items}
														selected={selected}
														isSelecting={isSelecting}
														canEdit={canEdit}
														onSelect={select}
														onAdd={() => addItem(group.section?.id)}
														onEdit={() => setPanel({ kind: "section", section: group.section })}
														onRemove={() => group.section && void editor.sections.remove(group.section)}
													/>
												)}
												{group.items.length === 0 ? (
													<p className="px-[18px] py-3 text-note text-ink-3 max-md:px-4">{t("emptySection")}</p>
												) : (
													<ul className="divide-y divide-line">
														{group.items.map((item) => (
															<DishRow
																key={item.id}
																item={item}
																context={context}
																canEdit={canEdit}
																canMarkSoldOut={canMarkSoldOut}
																isSelecting={isSelecting}
																isSelected={selected.has(item.id)}
																isMarked={item.id === markedId}
																actions={actions}
															/>
														))}
													</ul>
												)}
											</section>
										),
								)
							)}
						</section>
					</>
				)}
			</div>
			{isList && (chosen.length > 0 || isSelecting) && (
				<BulkBar
					items={chosen}
					sections={sections}
					context={context}
					editor={editor}
					onClear={clearSelection}
					onDone={clearSelection}
					onShowUncategorized={() => {
						clearSelection();
						setFilters(["uncategorized"]);
					}}
				/>
			)}
			{panel?.kind === "section" && (
				<SectionDialog section={panel.section} editor={editor} onClose={() => setPanel(null)} />
			)}
			{panel?.kind === "translate" && (
				<BulkTranslateDialog catalog={catalog} editor={editor} onClose={() => setPanel(null)} />
			)}
			{panel?.kind === "deleted" && <DeletedItemsSheet editor={editor} onClose={() => setPanel(null)} />}
			{panel?.kind === "export" && (
				<ExportDialog kind="menus" period={null} hasPeriod={false} isPersonal={false} onClose={() => setPanel(null)} />
			)}
		</Page>
	);
}

/** 複数の料理をまとめて選択する欄。一部だけを選択している場合は、中間の状態を表示する */
function SelectAll({
	label,
	items,
	selected,
	isLabelShown,
	className,
	onSelect,
}: {
	label: string;
	items: readonly MenuItem[];
	selected: ReadonlySet<string>;
	isLabelShown?: boolean;
	className?: string;
	onSelect: (items: readonly MenuItem[], isOn: boolean) => void;
}) {
	const count = items.filter(({ id }) => selected.has(id)).length;
	const isAll = count === items.length;
	return (
		<label
			className={cx("relative flex items-center", !isLabelShown && "-mx-2 -my-3 size-tap justify-center", className)}>
			<input
				type="checkbox"
				aria-label={label}
				checked={isAll}
				ref={(input) => {
					if (input) input.indeterminate = count > 0 && !isAll;
				}}
				onChange={() => onSelect(items, !isAll)}
				className={cx("size-5 shrink-0", isLabelShown && "ml-1", LINK_ACCENT)}
			/>
			{isLabelShown && <span className="text-body">{label}</span>}
		</label>
	);
}

function GroupHeader({
	section,
	items,
	selected,
	isSelecting,
	canEdit,
	onSelect,
	onAdd,
	onEdit,
	onRemove,
}: {
	section: MenuSection | null;
	items: readonly MenuItem[];
	selected: ReadonlySet<string>;
	isSelecting: boolean;
	canEdit: boolean;
	onSelect: (items: readonly MenuItem[], isOn: boolean) => void;
	onAdd: () => void;
	onEdit: () => void;
	onRemove: () => void;
}) {
	const t = useT(listMessages);
	const common = useT(menuMessages);
	const name = section?.name ?? t("noSection");
	return (
		<div className="flex min-h-tap items-center gap-3 border-b border-line bg-surface-2 px-[18px] max-md:px-4">
			{canEdit && items.length > 0 && (
				<SelectAll
					label={t("selectSection", { name })}
					items={items}
					selected={selected}
					onSelect={onSelect}
					className={cx("shrink-0", !isSelecting && "hidden @min-[840px]:flex")}
				/>
			)}
			<h2 className="flex min-w-0 flex-1 items-baseline gap-2 py-2 text-body font-bold">
				<span className="min-w-0 truncate">{name}</span>
				<span className="shrink-0 text-note font-normal text-ink-3 tabular-nums">
					{common("nItems", { n: items.length })}
				</span>
			</h2>
			{canEdit && !isSelecting && section && (
				<div className="-mr-2 flex shrink-0 items-center">
					<Button
						variant="quiet"
						className="!px-2.5 !text-note"
						aria-label={t("addToSection", { name })}
						onClick={onAdd}>
						{t("add")}
					</Button>
					<Menu
						label={t("sectionMore", { name })}
						align="end"
						trigger={
							<IconButton label={t("sectionMore", { name })}>
								<MoreHorizontal aria-hidden className="size-5" />
							</IconButton>
						}
						groups={[
							{
								items: [
									{ key: "edit", label: t("sectionEdit"), onSelect: onEdit },
									{
										key: "remove",
										label: t("sectionRemove"),
										description: t("sectionRemoveHint"),
										onSelect: onRemove,
									},
								],
							},
						]}
					/>
				</div>
			)}
		</div>
	);
}
