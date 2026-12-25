import type { Focal } from "@shared/domain/storeImage";
import { useRef, useState, type PointerEvent } from "react";
import { useT } from "../../lib/i18n";
import { Button, Dialog } from "../../ui";
import type { PhotoSource } from "./itemDraft";
import { menuMessages } from "./messages";

const clamp = (value: number) => Math.min(100, Math.max(0, value));

/** 縦長の枠に入れる範囲を選ぶ。位置（％）の意味は、API の切り抜きと CSS の object-position で同じ */
export function CropDialog({
	source,
	onDone,
	onClose,
}: {
	source: PhotoSource;
	onDone: (focal: Focal) => void;
	onClose: () => void;
}) {
	const t = useT(menuMessages);
	const [focal, setFocal] = useState(source.focal);
	const [size, setSize] = useState<{ width: number; height: number } | null>(null);
	const frame = useRef<HTMLDivElement>(null);
	const dragged = useRef<{ x: number; y: number; focal: Focal } | null>(null);
	/** 動かせるのは、枠からはみ出している向きだけ */
	const axis = size && size.width / size.height > 9 / 16 ? "x" : "y";
	const drag = (event: PointerEvent) => {
		const from = dragged.current;
		const box = frame.current?.getBoundingClientRect();
		if (!from || !box || !size) return;
		const scale = Math.max(box.width / size.width, box.height / size.height);
		const hidden = { x: size.width * scale - box.width, y: size.height * scale - box.height }[axis];
		if (hidden < 1) return;
		const moved = { x: event.clientX - from.x, y: event.clientY - from.y }[axis];
		setFocal({ ...from.focal, [axis]: clamp(from.focal[axis] - (moved / hidden) * 100) });
	};
	const rounded = { x: Math.round(focal.x), y: Math.round(focal.y) };
	return (
		<Dialog
			isOpen
			onClose={onClose}
			title={t("cropTitle")}
			footer={
				<Button variant="primary" onClick={() => onDone(rounded)}>
					{t("cropDone")}
				</Button>
			}>
			<div className="flex flex-col items-center gap-3">
				<p className="w-full text-note text-ink-3">{t("cropHint")}</p>
				<div
					ref={frame}
					onPointerDown={(event) => {
						event.currentTarget.setPointerCapture(event.pointerId);
						dragged.current = { x: event.clientX, y: event.clientY, focal };
					}}
					onPointerMove={drag}
					onPointerUp={() => (dragged.current = null)}
					onPointerCancel={() => (dragged.current = null)}
					className="aspect-9/16 h-[min(52dvh,480px)] cursor-move touch-none overflow-hidden rounded-m bg-surface-2">
					<img
						src={source.url}
						alt=""
						draggable={false}
						onLoad={({ currentTarget: image }) => setSize({ width: image.naturalWidth, height: image.naturalHeight })}
						style={{ objectPosition: `${focal.x}% ${focal.y}%` }}
						className="size-full object-cover"
					/>
				</div>
				<label className="flex w-full items-center gap-3 text-note font-semibold">
					<span className="shrink-0">{t(axis === "x" ? "cropX" : "cropY")}</span>
					<input
						type="range"
						min={0}
						max={100}
						value={rounded[axis]}
						onChange={(event) => setFocal({ ...focal, [axis]: Number(event.target.value) })}
						className="min-h-tap flex-1 accent-cta"
					/>
				</label>
			</div>
		</Dialog>
	);
}
