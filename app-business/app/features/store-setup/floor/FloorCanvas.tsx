import { useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type PointerEvent } from "react";
import type { FloorArea, FloorGroup, FloorSeatType, FloorTable } from "@shared/contracts/stores";
import { cx } from "../../../lib/cx";
import { useT } from "../../../lib/i18n";
import { decorationMessages, floorMessages } from "./messages";
import { boxOf, GRID, moveBox, overlappingIds, type Box } from "./model";

/** これより小さくすると、卓を指で押せない。入りきらない分はずらして見る */
const MIN_SCALE = 0.42;
/** 指が触れただけの揺れを «動かした» にしない */
const DRAG_START = 5;

export type Moved = { tables: ReadonlyMap<string, Box>; decoration: { index: number; box: Box } | null };
type Drag = { kind: "table" | "decoration"; id: string; startX: number; startY: number; dx: number; dy: number };

export function FloorCanvas({
	area,
	tables,
	groups,
	seatTypes,
	selectedIds,
	selectedDecoration,
	badIds,
	onSelect,
	onSelectDecoration,
	onMove,
}: {
	area: FloorArea;
	tables: readonly FloorTable[];
	groups: readonly FloorGroup[];
	seatTypes: readonly FloorSeatType[];
	selectedIds: readonly string[];
	selectedDecoration: number | null;
	badIds: ReadonlySet<string>;
	onSelect: (id: string | null, isAdding: boolean) => void;
	onSelectDecoration: (index: number) => void;
	onMove: (moved: Moved) => void;
}) {
	const t = useT(floorMessages);
	const decorationName = useT(decorationMessages);
	const ref = useRef<HTMLDivElement>(null);
	const [width, setWidth] = useState(0);
	const [drag, setDrag] = useState<Drag | null>(null);
	/** 動かし終わりにも click が来る。選び直しにしない */
	const hasJustMoved = useRef(false);
	useLayoutEffect(() => {
		const node = ref.current!;
		const observer = new ResizeObserver(() => setWidth(node.clientWidth));
		observer.observe(node);
		return () => observer.disconnect();
	}, []);
	const scale = Math.min(1, Math.max(MIN_SCALE, width / area.width));
	const overlapping = overlappingIds(tables);

	/** 選んでいる卓を動かすと、一緒に選んだ卓も付いてくる */
	const movingIds = (id: string) => (selectedIds.includes(id) ? selectedIds : [id]);
	const boxOfTable = (table: FloorTable): Box =>
		drag?.kind === "table" && movingIds(drag.id).includes(table.id)
			? moveBox(boxOf(table), drag.dx, drag.dy, area)
			: boxOf(table);
	const boxOfDecoration = (index: number): Box => {
		const { x, y, width: w, height: h } = area.decorations[index]!;
		const box = { x, y, width: w, height: h };
		return drag?.kind === "decoration" && drag.id === String(index) ? moveBox(box, drag.dx, drag.dy, area) : box;
	};
	const commit = (kind: Drag["kind"], id: string, dx: number, dy: number) =>
		onMove(
			kind === "table"
				? {
						decoration: null,
						tables: new Map(
							tables
								.filter((table) => movingIds(id).includes(table.id))
								.map((table) => [table.id, moveBox(boxOf(table), dx, dy, area)]),
						),
					}
				: {
						tables: new Map(),
						decoration: { index: Number(id), box: moveBox(boxOfDecoration(Number(id)), dx, dy, area) },
					},
		);
	const handlers = (kind: Drag["kind"], id: string, onPress: (isAdding: boolean) => void) => ({
		onPointerDown: (event: PointerEvent<HTMLElement>) => {
			if (event.button !== 0) return;
			event.currentTarget.setPointerCapture(event.pointerId);
			hasJustMoved.current = false;
			setDrag({ kind, id, startX: event.clientX, startY: event.clientY, dx: 0, dy: 0 });
		},
		onPointerMove: (event: PointerEvent<HTMLElement>) => {
			if (!drag || drag.id !== id || drag.kind !== kind) return;
			const movedX = event.clientX - drag.startX;
			const movedY = event.clientY - drag.startY;
			if (drag.dx === 0 && drag.dy === 0 && Math.hypot(movedX, movedY) < DRAG_START) return;
			setDrag({ ...drag, dx: movedX / scale, dy: movedY / scale });
		},
		onPointerUp: () => {
			if (drag && (drag.dx !== 0 || drag.dy !== 0)) {
				hasJustMoved.current = true;
				commit(kind, id, drag.dx, drag.dy);
			}
			setDrag(null);
		},
		onPointerCancel: () => setDrag(null),
		onClick: (event: MouseEvent) => {
			if (!hasJustMoved.current) onPress(event.shiftKey);
			hasJustMoved.current = false;
		},
		onKeyDown: (event: KeyboardEvent) => {
			const step = event.shiftKey ? GRID * 5 : GRID;
			const move = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[
				event.key
			];
			if (!move) return;
			event.preventDefault();
			commit(kind, id, move[0]!, move[1]!);
		},
	});
	const styleOf = (box: Box) => ({
		left: box.x * scale,
		top: box.y * scale,
		width: box.width * scale,
		height: box.height * scale,
	});
	const centers = new Map(
		tables.map((table) => {
			const box = boxOfTable(table);
			return [table.id, { x: (box.x + box.width / 2) * scale, y: (box.y + box.height / 2) * scale }];
		}),
	);
	return (
		<div ref={ref} className="w-full overflow-auto overscroll-contain rounded-m border border-line-strong bg-canvas">
			<div
				role="group"
				aria-label={t("mapLabel", { area: area.name })}
				data-testid="floor-canvas"
				onPointerDown={(event) => event.target === event.currentTarget && onSelect(null, false)}
				className="relative"
				style={{ width: area.width * scale, height: area.height * scale }}>
				<svg aria-hidden className="pointer-events-none absolute inset-0 size-full">
					{groups.map((group) =>
						group.tableIds.slice(1).map((id, index) => {
							const from = centers.get(group.tableIds[index]!);
							const to = centers.get(id);
							return (
								from &&
								to && (
									<line
										key={`${group.id}-${id}`}
										x1={from.x}
										y1={from.y}
										x2={to.x}
										y2={to.y}
										className="stroke-line-input"
										strokeWidth={3}
										strokeDasharray="2 5"
										strokeLinecap="round"
									/>
								)
							);
						}),
					)}
				</svg>
				{area.decorations.map((item, index) => (
					<button
						key={index}
						type="button"
						aria-pressed={selectedDecoration === index}
						{...handlers("decoration", String(index), () => onSelectDecoration(index))}
						style={styleOf(boxOfDecoration(index))}
						className={cx(
							"absolute flex cursor-grab touch-none items-center justify-center overflow-hidden rounded-s border border-line bg-surface-3 text-sub text-ink-2 select-none",
							selectedDecoration === index && "border-2 border-ink font-bold",
						)}>
						{item.label ?? decorationName(item.kind)}
					</button>
				))}
				{tables.map((table) => {
					const isSelected = selectedIds.includes(table.id);
					const isBad = badIds.has(table.id) || overlapping.has(table.id);
					const type = seatTypes.find((item) => item.id === table.seatTypeId);
					return (
						<button
							key={table.id}
							type="button"
							aria-pressed={isSelected}
							aria-label={t("tableLabel", {
								name: table.name,
								min: table.minParty,
								max: table.maxParty,
								type: type?.name ?? "",
								more: overlapping.has(table.id) ? ` ${t("overlaps")}` : "",
							})}
							{...handlers("table", table.id, (isAdding) => onSelect(table.id, isAdding))}
							style={{ ...styleOf(boxOfTable(table)), rotate: table.rotation ? `${table.rotation}deg` : undefined }}
							className={cx(
								"absolute flex cursor-grab touch-none flex-col items-center justify-center overflow-hidden border bg-surface px-0.5 leading-tight select-none",
								table.shape === "round" ? "rounded-full" : "rounded-m",
								isSelected ? "z-10 border-[3px] border-ink bg-surface-2 shadow-e1" : "border-line-input",
								isBad && !isSelected && "border-2 border-danger",
								drag?.id === table.id && "cursor-grabbing",
							)}>
							<span className="max-w-full truncate text-body font-bold">{table.name}</span>
							<span className="max-w-full truncate text-sub text-ink-3">
								{table.minParty === table.maxParty ? table.maxParty : `${table.minParty}〜${table.maxParty}`}
								{t("people")}
							</span>
						</button>
					);
				})}
			</div>
		</div>
	);
}
