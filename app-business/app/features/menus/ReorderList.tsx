import type { MenuDetail } from "@shared/contracts/menus";
import { groupItems, type MenuItem, type MenuSection } from "@shared/domain/menu";
import {
	closestCenter,
	DndContext,
	KeyboardSensor,
	PointerSensor,
	TouchSensor,
	useSensor,
	useSensors,
	type DragEndEvent,
} from "@dnd-kit/core";
import {
	arrayMove,
	SortableContext,
	sortableKeyboardCoordinates,
	useSortable,
	verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { ChevronDown, ChevronUp, GripVertical } from "lucide-react";
import { useMemo } from "react";
import { cx } from "../../lib/cx";
import { useT } from "../../lib/i18n";
import { IconButton } from "../../ui";
import type { useMenuEditor } from "./api";
import { menuMessages } from "./messages";

type Line = { id: string } & ({ section: MenuSection } | { item: MenuItem });
const isSection = (line: Line): line is Line & { section: MenuSection } => "section" in line;

/**
 * 並べ替え。見出しと品を 1 本の列にして、上にある見出しの区分へ入れる。
 *
 * 【設計】区分ごとに別々の箱にすると、品 200 の店で «遠くの区分へ動かす» ができない。
 * つまんで動かすのが難しい人と端末のために、同じことが矢印でもできる。
 */
export function ReorderList({ detail, editor }: { detail: MenuDetail; editor: ReturnType<typeof useMenuEditor> }) {
	const t = useT(menuMessages);
	const lines = useMemo(
		() =>
			groupItems(detail.sections, detail.items).flatMap((group): Line[] => [
				...(group.section ? [{ id: group.section.id, section: group.section }] : []),
				...group.items.map((item) => ({ id: item.id, item })),
			]),
		[detail.sections, detail.items],
	);
	const sensors = useSensors(
		useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
		useSensor(TouchSensor, { activationConstraint: { delay: 150, tolerance: 8 } }),
		useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
	);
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
			<IconButton label={`${name} ${t("moveUp")}`} disabled={!onUp} onClick={() => onUp?.()}>
				<ChevronUp aria-hidden className="size-5" />
			</IconButton>
			<IconButton label={`${name} ${t("moveDown")}`} disabled={!onDown} onClick={() => onDown?.()}>
				<ChevronDown aria-hidden className="size-5" />
			</IconButton>
		</>
	);
	return (
		<DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
			<SortableContext items={lines.map((line) => line.id)} strategy={verticalListSortingStrategy}>
				<ul className="border-y border-line">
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
