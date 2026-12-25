import type { StorePhoto } from "@shared/contracts/storeMedia";
import {
	closestCenter,
	DndContext,
	KeyboardSensor,
	PointerSensor,
	TouchSensor,
	useSensor,
	useSensors,
} from "@dnd-kit/core";
import {
	arrayMove,
	rectSortingStrategy,
	SortableContext,
	sortableKeyboardCoordinates,
	useSortable,
} from "@dnd-kit/sortable";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { cx } from "../../lib/cx";
import { useT } from "../../lib/i18n";
import { Button, IconButton } from "../../ui";
import { photoMessages } from "./messages";
import { StorePicture } from "./StorePicture";

/** 並べ替えの操作。タッチでは少し押し続けてから動く（画面を送る操作と取り違えない） */
export const useSortSensors = () =>
	useSensors(
		useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
		useSensor(TouchSensor, { activationConstraint: { delay: 150, tolerance: 8 } }),
		useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
	);

/** 写真の並べ替え。客のページに出る順。つまんでも、矢印でも動かせる */
export function ReorderPhotos({
	photos,
	onReorder,
	onDone,
}: {
	photos: readonly StorePhoto[];
	onReorder: (photos: readonly StorePhoto[]) => unknown;
	onDone: () => void;
}) {
	const t = useT(photoMessages);
	const sensors = useSortSensors();
	const move = (from: number, to: number) => {
		if (from !== to && to >= 0 && to < photos.length) void onReorder(arrayMove([...photos], from, to));
	};
	const at = (id: unknown) => photos.findIndex((photo) => photo.id === id);
	return (
		<>
			<div className="flex flex-wrap items-center justify-between gap-3">
				<p className="text-body text-ink-3">{t("reorderHint")}</p>
				<Button variant="primary" onClick={onDone}>
					{t("reorderDone")}
				</Button>
			</div>
			<DndContext
				sensors={sensors}
				collisionDetection={closestCenter}
				onDragEnd={({ active, over }) => over && move(at(active.id), at(over.id))}>
				<SortableContext items={photos.map((photo) => photo.id)} strategy={rectSortingStrategy}>
					<ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
						{photos.map((photo, index) => (
							<Tile key={photo.id} photo={photo} name={t("photoAlt", { kind: t(`kind_${photo.kind}`), n: index + 1 })}>
								<IconButton label={t("moveUp")} disabled={index === 0} onClick={() => move(index, index - 1)}>
									<ChevronLeft aria-hidden className="size-5" />
								</IconButton>
								<span className="text-body tabular-nums">{index + 1}</span>
								<IconButton
									label={t("moveDown")}
									disabled={index === photos.length - 1}
									onClick={() => move(index, index + 1)}>
									<ChevronRight aria-hidden className="size-5" />
								</IconButton>
							</Tile>
						))}
					</ul>
				</SortableContext>
			</DndContext>
		</>
	);
}

function Tile({ photo, name, children }: { photo: StorePhoto; name: string; children: React.ReactNode }) {
	const { setNodeRef, attributes, listeners, transform, transition, isDragging } = useSortable({ id: photo.id });
	return (
		<li
			ref={setNodeRef}
			style={{
				transform: transform ? `translate3d(${transform.x}px, ${transform.y}px, 0)` : undefined,
				transition,
			}}
			className={cx("flex flex-col", isDragging && "relative z-1")}>
			<button
				type="button"
				{...attributes}
				{...listeners}
				aria-label={name}
				className={cx("cursor-grab touch-manipulation overflow-hidden rounded-m", isDragging && "shadow-e2")}>
				<StorePicture image={photo.image} size="medium" className="aspect-4/3 w-full" />
			</button>
			<div className="flex items-center justify-between">{children}</div>
		</li>
	);
}
