import type { MenuCatalog } from "@shared/contracts/menus";
import { groupItems, type MenuItem, type MenuSection } from "@shared/domain/menu";
import { closestCenter, DndContext, type DragEndEvent } from "@dnd-kit/core";
import { arrayMove, SortableContext, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { ChevronDown, ChevronUp, GripVertical } from "lucide-react";
import { useMemo } from "react";
import { cx } from "../../lib/cx";
import { useT } from "../../lib/i18n";
import { IconButton } from "../../ui";
import { useSortSensors } from "../photos/ReorderPhotos";
import type { MenuEditor } from "./api";
import { listMessages } from "./listMessages";

type Line = { id: string } & ({ section: MenuSection } | { item: MenuItem });
const isSection = (line: Line): line is Line & { section: MenuSection } => "section" in line;

/**
 * 並べ替え。見出しと料理を 1 列に並べ、料理は直前の見出しに入れる。
 *
 * 【設計】見出しごとに別の一覧にすると、料理が多い店舗で «離れた見出しへ移動する» 操作ができない。
 * ドラッグが難しい場合のために、同じ操作を矢印のボタンでも行える。
 */
export function ReorderList({ catalog, editor }: { catalog: MenuCatalog; editor: MenuEditor }) {
	const t = useT(listMessages);
	const lines = useMemo(
		() =>
			groupItems(catalog.sections, catalog.items).flatMap((group): Line[] => [
				...(group.section ? [{ id: group.section.id, section: group.section }] : []),
				...group.items.map((item) => ({ id: item.id, item })),
			]),
		[catalog.sections, catalog.items],
	);
	const sensors = useSortSensors();
	const save = (next: readonly Line[]) => {
		const groups: { sectionId: string | null; itemIds: string[] }[] = [{ sectionId: null, itemIds: [] }];
		for (const line of next) {
			if (isSection(line)) groups.push({ sectionId: line.id, itemIds: [] });
			else groups.at(-1)!.itemIds.push(line.id);
		}
		void editor.saveLayout({ groups });
	};
	const move = (from: number, to: number) => {
		if (to >= 0 && to < lines.length && from !== to) save(arrayMove([...lines], from, to));
	};
	const onDragEnd = ({ active, over }: DragEndEvent) => {
		if (!over) return;
		move(
			lines.findIndex((line) => line.id === active.id),
			lines.findIndex((line) => line.id === over.id),
		);
	};
	const sections = lines.filter(isSection);
	const moveSection = (id: string, by: number) => {
		const ids = sections.map((line) => line.id);
		const from = ids.indexOf(id);
		void editor.saveLayout({ sectionIds: arrayMove(ids, from, from + by) });
	};
	const arrows = (name: string, onUp: (() => void) | null, onDown: (() => void) | null) => (
		<>
			<IconButton label={t("moveUp", { name })} disabled={!onUp} onClick={() => onUp?.()}>
				<ChevronUp aria-hidden className="size-5" />
			</IconButton>
			<IconButton label={t("moveDown", { name })} disabled={!onDown} onClick={() => onDown?.()}>
				<ChevronDown aria-hidden className="size-5" />
			</IconButton>
		</>
	);
	return (
		<DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
			<SortableContext items={lines.map((line) => line.id)} strategy={verticalListSortingStrategy}>
				<ul className="overflow-hidden rounded-l border border-line">
					{lines.map((line, index) => (
						<Row key={line.id} line={line}>
							{isSection(line)
								? arrows(
										line.section.name,
										sections.indexOf(line) > 0 ? () => moveSection(line.id, -1) : null,
										sections.indexOf(line) < sections.length - 1 ? () => moveSection(line.id, 1) : null,
									)
								: arrows(
										line.item.name,
										index > 0 ? () => move(index, index - 1) : null,
										index < lines.length - 1 ? () => move(index, index + 1) : null,
									)}
						</Row>
					))}
				</ul>
			</SortableContext>
		</DndContext>
	);
}

function Row({ line, children }: { line: Line; children: React.ReactNode }) {
	const isHeading = isSection(line);
	const sortable = useSortable({ id: line.id, disabled: { draggable: isHeading } });
	const { transform, transition, isDragging } = sortable;
	const name = isHeading ? line.section.name : line.item.name;
	return (
		<li
			ref={sortable.setNodeRef}
			style={{ transform: transform ? `translate3d(0, ${transform.y}px, 0)` : undefined, transition }}
			className={cx(
				"flex min-h-13 items-center gap-1 border-b border-line last:border-b-0",
				isHeading ? "bg-surface-2 pl-3" : "bg-surface",
				isDragging && "relative z-1 shadow-e2",
			)}>
			{!isHeading && (
				<button
					type="button"
					{...sortable.attributes}
					{...sortable.listeners}
					aria-label={name}
					className="flex size-tap shrink-0 cursor-grab touch-none items-center justify-center text-ink-3">
					<GripVertical aria-hidden className="size-5" />
				</button>
			)}
			<span className={cx("min-w-0 flex-1 truncate text-body", isHeading && "font-bold")}>{name}</span>
			{children}
		</li>
	);
}
