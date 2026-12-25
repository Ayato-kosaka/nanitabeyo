import type { ReactNode } from "react";
import { cx } from "../lib/cx";
import { TextLink } from "./Link";
import { FRAME } from "./surface";

export type MetricTone = "neutral" | "alert" | "caution";

/** 指標のカードを並べる行。1024px 以上では枚数と同じ列数（3 枚か 4 枚）、それより狭い画面では 2 列。端数の 1 枚は幅いっぱいに置く */
export const MetricCards = ({ label, children }: { label: string; children: ReactNode }) => (
	<div
		role="group"
		aria-label={label}
		className="grid grid-cols-2 gap-4 max-md:gap-3 max-lg:[&>:last-child:nth-child(odd)]:col-span-2 lg:grid-cols-3 lg:has-[>:nth-child(4)]:grid-cols-4">
		{children}
	</div>
);

/** 丸いラベル。増減・期間・要対応を短く示す */
export function Pill({ tone = "neutral", children }: { tone?: MetricTone; children: ReactNode }) {
	return (
		<span
			className={cx(
				"inline-flex h-6 shrink-0 items-center gap-1 rounded-full px-2 text-sub font-medium whitespace-nowrap",
				tone === "alert"
					? "bg-danger-tint text-danger"
					: tone === "caution"
						? "bg-warn-tint text-warn"
						: "bg-surface-2 text-ink-3",
			)}>
			{children}
		</span>
	);
}

/** 増減の三角。色ではなく向きで示す */
export const Arrow = ({ isUp }: { isUp: boolean }) => (
	<svg aria-hidden viewBox="0 0 10 9" className="h-[9px] w-2.5 shrink-0">
		<path fill="currentColor" d={isUp ? "M5 0 10 9H0z" : "M5 9 0 0h10z"} />
	</svg>
);

/**
 * 指標 1 つのカード。名称と丸いラベル → 値と単位 → 補足と推移 → リンク。
 *
 * 【設計】通常はリンクだけが押せる（カード全体を押せる形にすると、中のリンクと押す場所が重なる）。
 * グラフを切り替えるカードは onSelect を渡す。そのときはカード全体が 1 つのボタンになり、リンクは置けない。
 */
export function MetricCard({
	label,
	value,
	unit,
	pill,
	note,
	trend,
	tone = "neutral",
	link,
	isLoading,
	...select
}: {
	label: string;
	/** 値が無いときは、理由を note に書いて «—» を渡す */
	value: string;
	unit?: string;
	pill?: ReactNode;
	note?: ReactNode;
	/** 折れ線。スマートフォンでは出さない */
	trend?: readonly number[];
	tone?: MetricTone;
	isLoading?: boolean;
} & (
	| { link?: { to: string; label: string }; onSelect?: undefined; isSelected?: undefined }
	| { link?: undefined; onSelect: () => void; isSelected: boolean }
)) {
	const color = tone === "alert" ? "text-alert" : tone === "caution" ? "text-caution" : "";
	const body = (
		<>
			<span className="flex min-h-6 items-center justify-between gap-2 max-md:flex-wrap">
				<span
					className={cx(
						"text-sub",
						tone === "alert"
							? "font-bold text-alert"
							: tone === "caution"
								? "font-bold text-caution-ink"
								: "font-medium text-ink-3",
					)}>
					{label}
				</span>
				{!isLoading && pill}
			</span>
			{isLoading ? (
				<span aria-hidden className="mt-5 mb-[7px] h-7 w-24 rounded-s bg-surface-2" />
			) : (
				<span className="mt-[11px] flex items-baseline gap-1 whitespace-nowrap max-md:mt-1.5">
					<span
						className={cx(
							"text-value leading-[43px] font-bold max-md:text-value-m max-md:leading-[32px]",
							color || "text-ink-strong",
						)}>
						{value}
					</span>
					{unit && <span className="text-section text-ink-3">{unit}</span>}
				</span>
			)}
			<span className="mt-3.5 flex min-h-7 items-center justify-between gap-3 max-md:mt-1.5 max-md:min-h-5">
				<span className="text-sub leading-5 text-ink-3">
					{isLoading ? <span aria-hidden className="block h-3 w-28 rounded-s bg-surface-2" /> : note}
				</span>
				{trend?.some((one) => one > 0) && !isLoading && <Trend values={trend} className={color || "text-ink-4"} />}
			</span>
		</>
	);
	const frame = cx(
		FRAME,
		"flex min-w-0 flex-col px-[18px] py-4 text-left max-md:px-3.5 max-md:py-3",
		tone === "alert" && "border-alert-line!",
		tone === "caution" && "border-caution-line!",
	);
	if (select.onSelect) {
		return (
			<button
				type="button"
				aria-pressed={select.isSelected}
				aria-busy={isLoading}
				onClick={select.onSelect}
				className={cx(
					frame,
					"relative",
					select.isSelected
						? "border-link! before:absolute before:inset-x-0 before:top-0 before:h-0.5 before:rounded-t-l before:bg-link"
						: "hover-fine:border-line-strong!",
				)}>
				{body}
			</button>
		);
	}
	return (
		<div role="group" aria-label={label} aria-busy={isLoading} className={frame}>
			{body}
			{link && (
				<span className="mt-auto flex pt-3">
					<TextLink to={link.to} tone={tone === "neutral" ? "link" : tone}>
						{link.label}
					</TextLink>
				</span>
			)}
		</div>
	);
}

const [WIDTH, HEIGHT] = [88, 22];
/** 推移の折れ線。目盛りは付けない（向きだけを示し、値は隣に文字で書く） */
function Trend({ values, className }: { values: readonly number[]; className: string }) {
	if (values.length < 2) return null;
	const [low, high] = [Math.min(...values), Math.max(...values)];
	const points = values.map((value, index) => {
		const x = (index / (values.length - 1)) * WIDTH;
		// すべて同じ値なら、中央に水平の線を引く
		const y = high === low ? HEIGHT / 2 : 2 + (1 - (value - low) / (high - low)) * (HEIGHT - 8);
		return `${x.toFixed(1)} ${y.toFixed(1)}`;
	});
	const line = `M${points.join("L")}`;
	return (
		<svg
			aria-hidden
			width={WIDTH}
			height={HEIGHT}
			viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
			className={cx("shrink-0 self-end max-md:hidden", className)}>
			<path d={`${line}L${WIDTH} ${HEIGHT}L0 ${HEIGHT}Z`} fill="currentColor" fillOpacity={0.06} />
			<path d={line} fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinejoin="round" />
		</svg>
	);
}

/** グラフの下の要点。破線で区切り、名称・値・補足を 3 つまで並べる */
export function KeyFigures({
	items,
}: {
	items: readonly { label: string; value: string; unit?: string; note?: ReactNode }[];
}) {
	return (
		<dl className="grid grid-cols-3 gap-3 border-t border-dashed border-line pt-[18px]">
			{items.map((item) => (
				<div key={item.label} className="min-w-0">
					<dt className="text-sub leading-[18px] text-ink-3">{item.label}</dt>
					<dd className="mt-0.5 leading-6 whitespace-nowrap">
						<span className="text-point font-bold text-ink-strong">{item.value}</span>
						{item.unit && <span className="ml-0.5 text-sub text-ink-3">{item.unit}</span>}
					</dd>
					{item.note && <dd className="mt-0.5 text-sub leading-[18px] text-ink-3">{item.note}</dd>}
				</div>
			))}
		</dl>
	);
}
