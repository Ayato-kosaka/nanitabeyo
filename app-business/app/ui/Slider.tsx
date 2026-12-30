import type { ComponentProps } from "react";
import { cx } from "../lib/cx";

/** 連続した値を選ぶ。選んだ範囲を青で示し、線は 4px、押せる高さは 44px にする */
export function Slider({
	value,
	min,
	max,
	className,
	...rest
}: Omit<ComponentProps<"input">, "type" | "value" | "min" | "max"> & { value: number; min: number; max: number }) {
	const share = max > min ? (value - min) / (max - min) : 0;
	return (
		<span className={cx("relative inline-flex h-tap min-w-0 items-center", className)}>
			<span aria-hidden className="absolute inset-x-0 h-1 overflow-hidden rounded-full bg-surface-3">
				<span className="block h-full bg-link" style={{ width: `${Math.min(1, Math.max(0, share)) * 100}%` }} />
			</span>
			<input {...rest} type="range" min={min} max={max} value={value} className="slider relative h-full w-full" />
		</span>
	);
}
