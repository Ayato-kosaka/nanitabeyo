import type { Focal, StoreImage } from "@shared/domain/storeImage";
import type { KeyboardEvent, PointerEvent } from "react";
import { useT } from "../../lib/i18n";
import { photoMessages } from "./messages";

const ARROWS: Partial<Record<string, Focal>> = {
	ArrowLeft: { x: -5, y: 0 },
	ArrowRight: { x: 5, y: 0 },
	ArrowUp: { x: 0, y: -5 },
	ArrowDown: { x: 0, y: 5 },
};
const clamp = (value: number) => Math.min(100, Math.max(0, Math.round(value)));

/** 写真のどこを残すか。切り抜いた画像は作らない（枠の形が増えても、元の 1 枚から切れるように） */
export function FocalPicker({
	image,
	focal,
	onChange,
}: {
	image: StoreImage;
	focal: Focal;
	onChange: (focal: Focal) => void;
}) {
	const t = useT(photoMessages);
	const moveTo = (event: PointerEvent<HTMLButtonElement>) => {
		const box = event.currentTarget.getBoundingClientRect();
		onChange({
			x: clamp(((event.clientX - box.left) / box.width) * 100),
			y: clamp(((event.clientY - box.top) / box.height) * 100),
		});
	};
	const onKeyDown = (event: KeyboardEvent) => {
		const step = ARROWS[event.key];
		if (!step) return;
		event.preventDefault();
		onChange({ x: clamp(focal.x + step.x), y: clamp(focal.y + step.y) });
	};
	const crop = (className: string) => (
		<img
			src={image.mediumUrl}
			alt=""
			style={{ objectPosition: `${focal.x}% ${focal.y}%` }}
			className={`rounded-m bg-surface-2 object-cover ${className}`}
		/>
	);
	return (
		<div className="flex flex-col gap-3">
			<p className="text-note text-ink-3">{t("focalHint")}</p>
			<button
				type="button"
				aria-label={t("focalLabel", { x: focal.x, y: focal.y })}
				onPointerDown={(event) => {
					event.currentTarget.setPointerCapture(event.pointerId);
					moveTo(event);
				}}
				onPointerMove={(event) => event.buttons > 0 && moveTo(event)}
				onKeyDown={onKeyDown}
				className="relative mx-auto w-fit touch-none overflow-hidden rounded-m">
				<img src={image.mediumUrl} alt="" draggable={false} className="max-h-[44dvh] max-w-full" />
				<span
					aria-hidden
					style={{ left: `${focal.x}%`, top: `${focal.y}%` }}
					className="absolute size-9 -translate-x-1/2 -translate-y-1/2 rounded-full border-3 border-on-fill shadow-e2 outline-2 outline-ink"
				/>
			</button>
			<div className="flex gap-4">
				<figure className="flex flex-1 flex-col gap-1">
					{crop("aspect-video w-full")}
					<figcaption className="text-sub text-ink-3">{t("focalWide")}</figcaption>
				</figure>
				<figure className="flex w-24 flex-col gap-1">
					{crop("aspect-square w-full")}
					<figcaption className="text-sub text-ink-3">{t("focalSquare")}</figcaption>
				</figure>
			</div>
		</div>
	);
}
