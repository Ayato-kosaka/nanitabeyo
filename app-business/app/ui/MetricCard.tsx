import type { ReactNode } from "react";
import { cx } from "../lib/cx";
import { TextButton, TextLink } from "./Link";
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
				"inline-flex h-6 shrink-0 items-center gap-1 rounded-full px-2 text-sub font-medium whitespace-nowrap max-md:h-5 max-md:gap-0.5 max-md:px-1.5 max-md:text-badge max-[23.75rem]:px-1",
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
 * 指標 1 つのカード。名称と丸いラベル → 値と単位 → 左に補足（2 行まで）・右に小さいグラフ → リンク。どのカードも同じ配置にする。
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
	graph,
	detail,
	isWideOnPhone,
	tone = "neutral",
	link,
	retry,
	isLoading,
	...select
}: {
	label: string;
	/** 値が無いときは、理由を note に書いて «—» を渡す */
	value: string;
	unit?: string;
	pill?: ReactNode;
	note?: ReactNode;
	/** 折れ線。スマートフォンでは、2 列分の幅を使うカードにだけ出す */
	trend?: readonly number[];
	/** 折れ線の代わりに置く小さいグラフ（幅は GRAPH_WIDTH）。スマートフォンでは出さない */
	graph?: ReactNode;
	/** スマートフォンだけで、補足の下の幅いっぱいに置く詳しいグラフ */
	detail?: ReactNode;
	/** スマートフォンで、2 列分の幅を使う */
	isWideOnPhone?: boolean;
	tone?: MetricTone;
	/** 値を取得できなかったとき、リンクの代わりに出す操作 */
	retry?: { label: string; onClick: () => void } | null;
	isLoading?: boolean;
} & (
	| { link?: { to: string; label: string }; onSelect?: undefined; isSelected?: undefined }
	| { link?: undefined; onSelect: () => void; isSelected: boolean }
)) {
	const color = tone === "alert" ? "text-alert" : tone === "caution" ? "text-caution" : "";
	const mark = isLoading ? null : pill;
	const body = (
		<>
			<span className="flex min-h-6 items-center justify-between gap-2 max-md:min-h-5">
				<span
					className={cx(
						// 狭い画面で、かぎ括弧の余白だけのために名称を折り返さない
						"text-sub [font-feature-settings:'palt']",
						tone === "alert"
							? "font-bold text-alert"
							: tone === "caution"
								? "font-bold text-caution-ink"
								: "font-medium text-ink-3",
					)}>
					{label}
				</span>
				{mark && <span className="flex max-md:hidden">{mark}</span>}
			</span>
			{isLoading ? (
				<span aria-hidden className="mt-5 mb-[7px] h-7 w-24 rounded-s bg-surface-2 max-md:mt-2 max-md:mb-1" />
			) : (
				<span className="mt-[11px] flex items-center justify-between gap-2 max-md:mt-0.5 max-md:flex-wrap max-md:justify-start max-md:gap-x-1.5 max-md:gap-y-0.5 max-[23.75rem]:gap-x-0.5">
					<span className="flex items-baseline gap-1 whitespace-nowrap">
						<span
							className={cx(
								"text-value leading-[43px] font-bold max-md:text-value-m max-md:leading-[32px] max-[23.75rem]:text-[21px]",
								color || "text-ink-strong",
							)}>
							{value}
						</span>
						{unit && <span className="text-section text-ink-3 max-md:text-sub">{unit}</span>}
					</span>
					{/* スマートフォンでは、4 枚とも値の右に置く */}
					{mark && <span className="flex md:hidden">{mark}</span>}
				</span>
			)}
			<span
				className={cx(
					"mt-2.5 flex items-center justify-between gap-3 max-md:mt-1",
					// 補足が 1 行のカードと 2 行のカードで、リンクの位置と、読み込みの前後の高さを変えない
					select.onSelect ? "min-h-7 max-md:min-h-5" : "min-h-10",
				)}>
				<span className="min-w-0 text-sub leading-5 text-ink-3 [font-feature-settings:'palt']">
					{isLoading ? <span aria-hidden className="block h-3 w-28 rounded-s bg-surface-2" /> : note}
				</span>
				{!isLoading &&
					(graph ? (
						<span style={{ width: GRAPH_WIDTH }} className="shrink-0 max-md:hidden">
							{graph}
						</span>
					) : (
						trend?.some((one) => one > 0) && (
							<Trend values={trend} className={cx(color || "text-ink-4", !isWideOnPhone && "max-md:hidden")} />
						)
					))}
			</span>
			{detail && !isLoading && <span className="mt-2 flex md:hidden">{detail}</span>}
		</>
	);
	const frame = cx(
		FRAME,
		"flex min-w-0 flex-col px-[18px] py-4 text-left max-md:px-3 max-md:py-3 max-[23.75rem]:px-2.5",
		tone === "alert" && "border-alert-line!",
		tone === "caution" && "border-caution-line!",
		isWideOnPhone && "max-md:col-span-2",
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
			{(retry || link) && (
				<span className="mt-auto flex pt-3">
					{retry ? (
						<TextButton onClick={retry.onClick}>{retry.label}</TextButton>
					) : (
						<TextLink to={link!.to} tone={tone === "neutral" ? "link" : tone}>
							{link!.label}
						</TextLink>
					)}
				</span>
			)}
		</div>
	);
}

export const GRAPH_WIDTH = 88;
const [WIDTH, HEIGHT] = [GRAPH_WIDTH, 22];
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
			className={cx("shrink-0", className)}>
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
