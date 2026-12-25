import type { MenuDetail } from "@shared/contracts/menus";
import { groupItems, type MenuItem, type MenuSection } from "@shared/domain/menu";
import { MoreHorizontal } from "lucide-react";
import { useCallback, useDeferredValue, useMemo, useState } from "react";
import { useNavigate, useParams } from "react-router";
import { useMenu, useMenuAccess, useMenuActions, useMenuEditor } from "../../../features/menus/api";
import { BulkBar } from "../../../features/menus/BulkBar";
import { BulkTranslateDialog } from "../../../features/menus/BulkTranslateDialog";
import { DeletedItemsSheet } from "../../../features/menus/DeletedItemsSheet";
import { ItemRow } from "../../../features/menus/ItemRow";
import { ItemSheet } from "../../../features/menus/ItemSheet";
import { MenuInfoSheet } from "../../../features/menus/MenuInfoSheet";
import { MenuPreview } from "../../../features/menus/MenuPreview";
import { menuMessages } from "../../../features/menus/messages";
import { PasteSheet } from "../../../features/menus/PasteSheet";
import { periodText } from "../../../features/menus/period";
import { PriceTable } from "../../../features/menus/PriceTable";
import { PublishDialog } from "../../../features/menus/PublishDialog";
import { ReorderList } from "../../../features/menus/ReorderList";
import { SectionDialog } from "../../../features/menus/SectionDialog";
import { matchesSearch, searchKey, useWhen } from "../../../features/menus/text";
import { useT } from "../../../lib/i18n";
import { useStore } from "../../../lib/store";
import {
	Badge,
	Button,
	EmptyState,
	ErrorState,
	IconButton,
	LinkButton,
	Menu,
	Page,
	SearchField,
	Select,
	Sheet,
	showToast,
	SkeletonRows,
	type MenuItem as Operation,
} from "../../../ui";

const FILTERS = {
	all: () => true,
	soldOut: (item) => item.stock !== "available",
	unpriced: (item) => item.priceAmount === null && !item.priceNote,
	uncategorized: (item) => item.dishCategory === null,
	noPhoto: (item) => item.photos.length === 0,
	unchecked: (item) => item.allergenStatus === "unchecked",
	hidden: (item) => item.isHidden,
} satisfies Record<string, (item: MenuItem) => boolean>;
type Filter = keyof typeof FILTERS;
type Mode = "list" | "select" | "reorder" | "prices";
type Panel =
	| { kind: "item"; id: string }
	| { kind: "newItem"; sectionId: string | null }
	| { kind: "section"; section: MenuSection | null }
	| { kind: "info" | "paste" | "translate" | "deleted" | "publish" | "preview" };

export default function MenuScreen() {
	const { menuId = "" } = useParams();
	const t = useT(menuMessages);
	const { store } = useStore();
	const menu = useMenu(menuId);
	const backTo = { to: `/app/${store.id}/menus`, label: t("title") };
	if (menu.data) return <MenuEditor key={menuId} detail={menu.data} backTo={backTo} />;
	return (
		<Page title={t("title")} backTo={backTo}>
			{menu.error ? <ErrorState error={menu.error} onRetry={() => void menu.refetch()} /> : <SkeletonRows count={10} />}
		</Page>
	);
}

function MenuEditor({ detail, backTo }: { detail: MenuDetail; backTo: { to: string; label: string } }) {
	const t = useT(menuMessages);
	const when = useWhen();
	const navigate = useNavigate();
	const { canEdit, canMarkSoldOut, isDemo } = useMenuAccess();
	const { menu } = detail;
	const editor = useMenuEditor(menu.id);
	const { send } = useMenuActions();
	const [mode, setMode] = useState<Mode>("list");
	const [panel, setPanel] = useState<Panel | null>(null);
	const [text, setText] = useState("");
	const [filter, setFilter] = useState<Filter>("all");
	const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());

	// 打った字を先に出し、一覧は後から追いつかせる（品 200 で、1 字ごとに入力を待たせない）
	const key = searchKey(useDeferredValue(text));
	const shown = useMemo(
		() => detail.items.filter((item) => FILTERS[filter](item) && matchesSearch(item, key)),
		[detail.items, filter, key],
	);
	const isNarrowed = filter !== "all" || key !== "";
	const chosen = detail.items.filter((item) => selected.has(item.id));
	const openItem = useCallback((id: string) => setPanel({ kind: "item", id }), []);
	const toggle = useCallback(
		(id: string) =>
			setSelected((current) => {
				const next = new Set(current);
				if (!next.delete(id)) next.add(id);
				return next;
			}),
		[],
	);
	const { setStock } = editor;
	const pressStock = useCallback(
		(item: MenuItem) => void setStock([item], item.stock === "available" ? "today" : "available"),
		[setStock],
	);
	const leaveMode = () => {
		setMode("list");
		setSelected(new Set());
	};
	const copyAsDraft = async () => {
		const id = crypto.randomUUID();
		const result = await send("POST", `/menus/${menu.id}/copy`, { id });
		if (!result.ok) return;
		showToast({ message: t("copied", { name: menu.name }) });
		void navigate(`${backTo.to}/${id}`);
	};

	const photosTo = menu.status === "draft" ? `${backTo.to}/import?menu=${menu.id}` : null;
	const operations: { items: Operation[] }[] = [
		{
			items: [
				{ key: "section", label: t("addSection"), onSelect: () => setPanel({ kind: "section", section: null }) },
				{ key: "paste", label: t("paste"), onSelect: () => setPanel({ kind: "paste" }) },
				...(photosTo ? [{ key: "photo", label: t("fromPhoto"), onSelect: () => void navigate(photosTo) }] : []),
				...(detail.items.length > 1
					? [
							{ key: "select", label: t("select"), onSelect: () => setMode("select") },
							{ key: "prices", label: t("pricesMode"), onSelect: () => setMode("prices") },
							{ key: "reorder", label: t("reorder"), onSelect: () => setMode("reorder") },
						]
					: []),
			],
		},
		{
			items: [
				{ key: "info", label: t("editInfo"), onSelect: () => setPanel({ kind: "info" }) },
				...(detail.items.length > 0
					? [{ key: "translate", label: t("bulkTranslate"), onSelect: () => setPanel({ kind: "translate" }) }]
					: []),
				{
					key: "copy",
					label: menu.status === "published" ? t("editAsDraft") : t("copy"),
					description: menu.status === "published" ? t("copyHint") : undefined,
					onSelect: () => void copyAsDraft(),
				},
				{ key: "deleted", label: t("deletedItems"), onSelect: () => setPanel({ kind: "deleted" }) },
			],
		},
	];
	const publishLabel = {
		published: null,
		scheduled: "changeSchedule",
		draft: "publish",
		past: "publishAgain",
	} as const;
	const publishKey = publishLabel[menu.status];
	const notice = {
		published: canEdit ? t("liveNotice") : null,
		scheduled: menu.publishAtMs === null ? null : t("scheduledNotice", { when: when(menu.publishAtMs) }),
		draft: null,
		past: t("pastNotice"),
	}[menu.status];
	const tone = { published: "ok", scheduled: "warn", draft: "neutral", past: "neutral" } as const;
	// 上のボタンから足す品は、いちばん上の区分から始める（区分のない品が、知らないうちに増えないように）
	const addItem = () => setPanel({ kind: "newItem", sectionId: detail.sections[0]?.id ?? null });
	const canAdd = canEdit && mode === "list" && detail.items.length > 0;
	const opened = panel?.kind === "item" ? detail.items.find((item) => item.id === panel.id) : undefined;

	return (
		<Page
			title={menu.name}
			backTo={backTo}
			isDemo={isDemo}
			lead={
				<span className="flex flex-wrap items-center gap-x-2 gap-y-1">
					<Badge tone={tone[menu.status]}>{t(`badge_${menu.status}`)}</Badge>
					<span>{t(`kind_${menu.kind}`)}</span>
					{periodText(menu, t) && <span>{periodText(menu, t)}</span>}
					{notice && <span>{notice}</span>}
					{isDemo && <span>{t("demoNote")}</span>}
				</span>
			}
			actions={
				<>
					{canAdd && (
						<Button
							variant={publishKey ? "secondary" : "primary"}
							className={publishKey ? "max-md:hidden" : undefined}
							onClick={addItem}>
							{t("addItem")}
						</Button>
					)}
					{canEdit && mode === "list" && publishKey && detail.items.length > 0 && (
						<Button
							variant="primary"
							disabledReason={detail.canPublish ? null : t("notVerifiedShort")}
							onClick={() => setPanel({ kind: "publish" })}>
							{t(publishKey)}
						</Button>
					)}
					{canEdit && mode === "list" && (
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
					)}
					{mode === "reorder" && (
						<Button variant="primary" onClick={leaveMode}>
							{t("reorderDone")}
						</Button>
					)}
				</>
			}>
			{/* スマホの題の横には主ボタン 1 つしか入らない。残りはここへ下ろす */}
			{mode === "list" && detail.items.length > 0 && (
				<div className="flex gap-2 pb-4 lg:hidden">
					{canAdd && publishKey && (
						<Button className="md:hidden" onClick={addItem}>
							{t("addItem")}
						</Button>
					)}
					<Button onClick={() => setPanel({ kind: "preview" })}>{t("preview")}</Button>
				</div>
			)}
			<div className="flex items-start gap-8">
				<div className="flex min-w-0 max-w-[860px] flex-1 flex-col gap-4">
					{mode === "reorder" ? (
						<>
							<p className="text-body text-ink-3">{t("reorderHint")}</p>
							<ReorderList detail={detail} editor={editor} />
						</>
					) : detail.items.length === 0 && detail.sections.length === 0 ? (
						<NoItems
							canEdit={canEdit}
							onAdd={addItem}
							onPaste={() => setPanel({ kind: "paste" })}
							photosTo={photosTo}
						/>
					) : (
						<>
							{detail.items.length === 0 && (
								<NoItems
									canEdit={canEdit}
									onAdd={addItem}
									onPaste={() => setPanel({ kind: "paste" })}
									photosTo={photosTo}
								/>
							)}
							{detail.items.length > 5 && (
								<div className="flex flex-wrap gap-2">
									<SearchField label={t("search")} value={text} onChange={setText} className="min-w-48 flex-1" />
									<Select
										aria-label={t("filterLabel")}
										className="w-52 max-sm:w-full"
										options={(Object.keys(FILTERS) as Filter[]).map((value) => ({
											value,
											label: `${t(`filter_${value}`)}（${detail.items.filter(FILTERS[value]).length}）`,
										}))}
										value={filter}
										onChange={setFilter}
									/>
								</div>
							)}
							{isNarrowed && shown.length === 0 ? (
								<EmptyState
									title={t("noMatch")}
									action={
										<Button
											onClick={() => {
												setText("");
												setFilter("all");
											}}>
											{t("clearFilter")}
										</Button>
									}
								/>
							) : mode === "prices" ? (
								<PriceTable detail={detail} items={shown} editor={editor} onDone={leaveMode} />
							) : (
								groupItems(detail.sections, shown).map(
									(group) =>
										// 絞り込み中と、品が 1 つも無い «区分なし» は、空の見出しを出さない
										(group.items.length > 0 || (group.section && !isNarrowed)) && (
											<section key={group.section?.id ?? "none"} className="pb-4">
												<GroupHeader
													section={group.section}
													hasSections={detail.sections.length > 0}
													count={group.items.length}
													isSelecting={mode === "select"}
													canEdit={canEdit}
													onAdd={() => setPanel({ kind: "newItem", sectionId: group.section?.id ?? null })}
													onEdit={() => setPanel({ kind: "section", section: group.section })}
													onRemove={() => group.section && void editor.sections.remove(group.section)}
													onSelect={() => setSelected(new Set([...selected, ...group.items.map((item) => item.id)]))}
												/>
												{group.items.length === 0 ? (
													<p className="border-t border-line py-3 text-body text-ink-3">{t("emptySection")}</p>
												) : (
													<ul className="divide-y divide-line border-y border-line">
														{group.items.map((item) => (
															<ItemRow
																key={item.id}
																item={item}
																canOpen={canEdit}
																canMarkSoldOut={canMarkSoldOut}
																isSelecting={mode === "select"}
																isSelected={selected.has(item.id)}
																onOpen={openItem}
																onToggle={toggle}
																onStock={pressStock}
															/>
														))}
													</ul>
												)}
											</section>
										),
								)
							)}
						</>
					)}
				</div>
				<aside
					aria-label={t("preview")}
					className="sticky top-0 hidden max-h-[calc(100dvh-(--spacing(16)))] w-80 shrink-0 overflow-y-auto border-l border-line pl-6 lg:block">
					<h2 className="pb-3 text-section font-bold">{t("preview")}</h2>
					<MenuPreview detail={detail} />
				</aside>
			</div>
			{mode === "select" && <BulkBar items={chosen} sections={detail.sections} editor={editor} onDone={leaveMode} />}
			{(opened || panel?.kind === "newItem") && (
				<ItemSheet
					key={opened?.id ?? "new"}
					detail={detail}
					item={opened ?? null}
					sectionId={panel?.kind === "newItem" ? panel.sectionId : null}
					editor={editor}
					onClose={() => setPanel(null)}
				/>
			)}
			{panel?.kind === "section" && (
				<SectionDialog section={panel.section} editor={editor} onClose={() => setPanel(null)} />
			)}
			{panel?.kind === "info" && <MenuInfoSheet detail={detail} onClose={() => setPanel(null)} />}
			{panel?.kind === "paste" && <PasteSheet detail={detail} editor={editor} onClose={() => setPanel(null)} />}
			{panel?.kind === "translate" && <BulkTranslateDialog detail={detail} onClose={() => setPanel(null)} />}
			{panel?.kind === "deleted" && <DeletedItemsSheet menuId={menu.id} onClose={() => setPanel(null)} />}
			{panel?.kind === "publish" && (
				<PublishDialog
					detail={detail}
					onShowUncategorized={() => {
						setFilter("uncategorized");
						setPanel(null);
					}}
					onClose={() => setPanel(null)}
				/>
			)}
			<Sheet isOpen={panel?.kind === "preview"} onClose={() => setPanel(null)} title={t("preview")}>
				<MenuPreview detail={detail} />
			</Sheet>
		</Page>
	);
}

function NoItems({
	canEdit,
	onAdd,
	onPaste,
	photosTo,
}: {
	canEdit: boolean;
	onAdd: () => void;
	onPaste: () => void;
	/** 写真からの登録は下書きにだけ入る */
	photosTo: string | null;
}) {
	const t = useT(menuMessages);
	return (
		<EmptyState
			title={t("noItems")}
			body={canEdit ? t("noItemsBody") : undefined}
			action={
				canEdit && (
					<div className="flex flex-wrap justify-center gap-2">
						<Button variant="primary" onClick={onAdd}>
							{t("addItem")}
						</Button>
						{photosTo && <LinkButton to={photosTo}>{t("fromPhoto")}</LinkButton>}
						<Button onClick={onPaste}>{t("paste")}</Button>
					</div>
				)
			}
		/>
	);
}

function GroupHeader({
	section,
	hasSections,
	count,
	isSelecting,
	canEdit,
	onAdd,
	onEdit,
	onRemove,
	onSelect,
}: {
	section: MenuSection | null;
	hasSections: boolean;
	count: number;
	isSelecting: boolean;
	canEdit: boolean;
	onAdd: () => void;
	onEdit: () => void;
	onRemove: () => void;
	onSelect: () => void;
}) {
	const t = useT(menuMessages);
	if (!section && !hasSections && !isSelecting) return null;
	const name = section?.name ?? t("noSection");
	return (
		<div className="flex min-h-tap items-center gap-1 pb-1">
			<h2 className="min-w-0 flex-1 text-section font-bold">
				{name}{" "}
				<span className="ml-1 whitespace-nowrap text-note font-normal text-ink-3">{t("nItems", { n: count })}</span>
			</h2>
			{isSelecting && count > 0 && (
				<Button variant="quiet" aria-label={`${name} ${t("selectSection")}`} onClick={onSelect}>
					{t("selectAll")}
				</Button>
			)}
			{canEdit && !isSelecting && (
				<Button variant="quiet" aria-label={t("addHere", { name })} onClick={onAdd}>
					{t("addHereShort")}
				</Button>
			)}
			{canEdit && !isSelecting && section && (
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
								{ key: "remove", label: t("sectionRemove"), description: t("sectionRemoveHint"), onSelect: onRemove },
							],
						},
					]}
				/>
			)}
		</div>
	);
}
