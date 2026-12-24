import { useId, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { cx } from "../../lib/cx";
import { useT } from "../../lib/i18n";
import { analyticsMessages } from "./messages";

/**
 * #2194 分析のグラフ。外の部品を足さず、色は tokens.css の --chart（主）と --chart-past（比べる相手）だけを使う。
 *
 * 【設計】値は «グラフの上の 1 行» に出し、浮かぶ吹き出しにしない。指で触ると吹き出しは指の下に隠れ、
 * スマホの端では画面からはみ出す。表に開ける所も付ける（色や高さを読めない人・写したい人のため）。
 */
export type ChartItem = {
	key: string;
	/** 横軸の短い名前。空なら書かない（目盛りの間引き） */
	label: string;
	/** 名前の下の 2 行目（曜日）。1 行に並べると、7 本でもスマホの幅に入らない */
	subLabel?: string;
	/** 値の 1 行と表に出す名前 */
	name: string;
	value: number;
	past?: number | null;
};

/** 上端の目盛り。読みやすい数へ切り上げる。粗くしすぎると、棒が下半分に固まって差が読めない */
function niceMax(max: number): number {
	if (max <= 0) return 1;
	const power = 10 ** Math.floor(Math.log10(max));
	const step = [1, 1.5, 2, 3, 4, 5, 6, 8, 10].find((multiple) => multiple * power >= max)!;
	return step * power;
}

export function ColumnChart({
	label,
	items,
	format,
	nameHead,
	valueHead,
	pastHead,
	showValues = false,
	className,
}: {
	/** 読み上げの要約。«何が・いくつ» の 1 文 */
	label: string;
	items: readonly ChartItem[];
	format: (value: number) => string;
	nameHead: string;
	valueHead: string;
	/** 比べる相手がある時だけ */
	pastHead?: string;
	/** 本数が少ないときは、棒の上に値を書いて目盛りを省く */
	showValues?: boolean;
	className?: string;
}) {
	const t = useT(analyticsMessages);
	const readoutId = useId();
	const plot = useRef<HTMLDivElement>(null);
	const [active, setActive] = useState<number | null>(null);
	const hasPast = pastHead !== undefined && items.some((item) => typeof item.past === "number");
	const peak = Math.max(0, ...items.map((item) => Math.max(item.value, item.past ?? 0)));
	const max = showValues ? Math.max(1, peak) : niceMax(peak);
	const height = (value: number) => `${(value / max) * 100}%`;
	const shown = active === null ? null : items[active];

	const pointAt = (event: PointerEvent) => {
		const box = plot.current!.getBoundingClientRect();
		const index = Math.floor(((event.clientX - box.left) / box.width) * items.length);
		setActive(Math.min(items.length - 1, Math.max(0, index)));
	};
	const onKeyDown = (event: KeyboardEvent) => {
		const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
		if (!step) return;
		event.preventDefault();
		setActive((now) => Math.min(items.length - 1, Math.max(0, now === null ? 0 : now + step)));
	};
	return (
		<figure className={cx("flex flex-col gap-2", className)}>
			<div className="flex min-h-6 flex-wrap items-center justify-between gap-x-4 gap-y-1 text-note">
				<p id={readoutId} aria-live="polite" className="text-ink-2">
					{shown && (
						<>
							{shown.name} <strong className="font-bold text-ink">{format(shown.value)}</strong>
							{hasPast && typeof shown.past === "number" && `（${pastHead} ${format(shown.past)}）`}
						</>
					)}
				</p>
				{hasPast && (
					<p className="flex gap-4 text-ink-2">
						<Key className="bg-(--chart)">{valueHead}</Key>
						<Key className="bg-(--chart-past)">{pastHead}</Key>
					</p>
				)}
			</div>
			<div
				role="img"
				aria-label={label}
				aria-describedby={readoutId}
				// 矢印キーで 1 本ずつ値を読む
				tabIndex={0}
				onKeyDown={onKeyDown}
				onBlur={() => setActive(null)}
				className="rounded-s">
				<div className="flex">
					{!showValues && (
						<div aria-hidden className="relative mr-2 h-40 w-10 shrink-0 text-right text-sub text-ink-3">
							<span className="absolute right-0 -top-2">{max.toLocaleString("en-US")}</span>
							<span className="absolute right-0 -bottom-2">0</span>
						</div>
					)}
					<div
						ref={plot}
						aria-hidden
						onPointerMove={pointAt}
						onPointerDown={pointAt}
						onPointerLeave={() => setActive(null)}
						className={cx(
							"relative flex min-w-0 flex-1 touch-pan-y border-b border-line-strong",
							showValues ? "h-44 pt-6" : "h-40",
						)}>
						{!showValues && <span className="absolute inset-x-0 top-0 border-t border-line" />}
						{items.map((item, index) => (
							<div
								key={item.key}
								className={cx(
									"flex h-full min-w-0 flex-1 items-end justify-center gap-0.5 px-px",
									index === active && "bg-surface-2",
								)}>
								{hasPast && (
									<span
										style={{ height: height(item.past ?? 0) }}
										className="w-full max-w-3 rounded-t-s bg-(--chart-past)"
									/>
								)}
								<span
									style={{ height: height(item.value) }}
									className="relative w-full max-w-6 rounded-t-s bg-(--chart)">
									{showValues && (
										<span className="absolute bottom-full left-1/2 -translate-x-1/2 pb-0.5 text-sub font-bold whitespace-nowrap text-ink">
											{item.value.toLocaleString("en-US")}
										</span>
									)}
								</span>
							</div>
						))}
					</div>
				</div>
				<div aria-hidden className={cx("flex pt-1 text-sub text-ink-3", !showValues && "ml-12")}>
					{items.map((item) => (
						<span key={item.key} className="flex min-w-0 flex-1 flex-col items-center whitespace-nowrap">
							{item.label}
							{item.subLabel && <span>{item.subLabel}</span>}
						</span>
					))}
				</div>
			</div>
			<ChartTable>
				<table className="w-full border-collapse text-note">
					<caption className="sr-only">{label}</caption>
					<thead>
						<tr className="border-b border-line-strong text-ink-3">
							<Head>{nameHead}</Head>
							<Head isNumber>{valueHead}</Head>
							{hasPast && <Head isNumber>{pastHead}</Head>}
						</tr>
					</thead>
					<tbody>
						{items.map((item) => (
							<tr key={item.key} className="border-b border-line">
								<th scope="row" className="py-1.5 pr-3 text-left font-normal">
									{item.name}
								</th>
								<td className="py-1.5 text-right">{format(item.value)}</td>
								{hasPast && (
									<td className="py-1.5 pl-3 text-right">
										{typeof item.past === "number" ? format(item.past) : t("none")}
									</td>
								)}
							</tr>
						))}
					</tbody>
				</table>
			</ChartTable>
		</figure>
	);
}

const Key = ({ className, children }: { className: string; children: ReactNode }) => (
	<span className="inline-flex items-center gap-1.5">
		<span aria-hidden className={cx("size-2.5 rounded-s", className)} />
		{children}
	</span>
);
const Head = ({ isNumber, children }: { isNumber?: boolean; children: ReactNode }) => (
	<th scope="col" className={cx("py-1.5 font-semibold", isNumber ? "pl-3 text-right" : "text-left")}>
		{children}
	</th>
);

/** グラフと同じ中身の表。ふだんは閉じておく */
function ChartTable({ children }: { children: ReactNode }) {
	const t = useT(analyticsMessages);
	return (
		<details className="no-print">
			<summary className="inline-flex min-h-tap cursor-pointer list-none items-center text-note font-semibold text-ink-2 underline underline-offset-4 [&::-webkit-details-marker]:hidden">
				{t("showTable")}
			</summary>
			<div className="max-h-80 overflow-y-auto">{children}</div>
		</details>
	);
}

/** 名前と値が全部見える横の棒。内訳や順位に使う */
export function BarList({
	label,
	items,
	max = Math.max(1, ...items.map((item) => item.value)),
}: {
	label: string;
	items: readonly { key: string; name: ReactNode; value: number; text: ReactNode; note?: ReactNode }[];
	/** 棒の右端の値。割合なら 1 */
	max?: number;
}) {
	return (
		<ul aria-label={label} className="flex flex-col gap-3">
			{items.map((item) => (
				<li key={item.key} className="flex flex-col gap-1">
					<span className="flex items-baseline justify-between gap-3 text-body">
						<span className="min-w-0 break-words">{item.name}</span>
						<span className="shrink-0 font-semibold">{item.text}</span>
					</span>
					<span aria-hidden className="block h-2 rounded-r-s bg-surface-2">
						<span
							style={{ width: `${Math.min(1, item.value / max) * 100}%` }}
							className="block h-full rounded-r-s bg-(--chart)"
						/>
					</span>
					{item.note && <span className="text-note text-ink-3">{item.note}</span>}
				</li>
			))}
		</ul>
	);
}

/** 行 × 列の数を、濃さと数字の両方で見せる表。値の読み上げは表そのものがする */
export function HeatTable({
	label,
	corner,
	columnUnit,
	columns,
	rows,
	format,
}: {
	label: string;
	corner: string;
	/** 列の見出しの単位（«時»）。1 列ずつ付けるとスマホの幅に入らない */
	columnUnit: string;
	columns: readonly { key: string; label: string; name: string }[];
	rows: readonly { key: string; label: string; values: readonly number[] }[];
	format: (value: number) => string;
}) {
	const max = Math.max(1, ...rows.flatMap((row) => row.values));
	return (
		<table className="w-full table-fixed border-separate border-spacing-0.5 text-sub">
			<caption className="sr-only">{label}</caption>
			<thead>
				<tr>
					<th scope="col" className="w-8 pr-1 text-right font-normal text-ink-3">
						<span className="sr-only">{corner}</span>
						<span aria-hidden>{columnUnit}</span>
					</th>
					{columns.map((column) => (
						<th key={column.key} scope="col" className="font-normal text-ink-3">
							<span aria-hidden>{column.label}</span>
							<span className="sr-only">{column.name}</span>
						</th>
					))}
				</tr>
			</thead>
			<tbody>
				{rows.map((row) => (
					<tr key={row.key}>
						<th scope="row" className="text-left font-semibold text-ink-2">
							{row.label}
						</th>
						{row.values.map((value, index) => (
							<td
								key={columns[index]!.key}
								// 55% より濃くすると、上に載る文字が読めなくなる
								style={{
									backgroundColor:
										value > 0
											? `color-mix(in srgb, var(--chart) ${Math.round(8 + (value / max) * 47)}%, var(--surface))`
											: undefined,
								}}
								className={cx(
									"h-9 rounded-s text-center",
									value > 0 ? "font-semibold text-ink" : "bg-surface-2 text-ink-3",
								)}>
								{value > 0 ? format(value) : <span className="sr-only">0</span>}
							</td>
						))}
					</tr>
				))}
			</tbody>
		</table>
	);
}
