import { useEffect, useId, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { useT } from "../../lib/i18n";
import { shortDay, type Figures, type MetricStyle } from "./format";
import { analyticsMessages } from "./messages";
import { Delta } from "./parts";
import { ticksOf } from "./scale";
import type { TrendPoint } from "./series";

/** 横軸の下に置く投稿。どの日に何を投稿したかを、表示回数の動きと同じ軸で読む */
export type ChartMark = { key: string; date: string; name: string; imageUrl: string | null };

/** 14 区切りまでは棒、それより長ければ折れ線 */
export const MAX_BARS = 14;
const LEFT = 48;
const RIGHT = 8;
const TOP = 22;
const MARK_ROW = 44;

/**
 * #2242 推移のグラフ。外の部品を足さず SVG で描く。色は tokens.css の --chart 系だけを使う。
 *
 * 【設計】
 * - 縦軸は 1 本。目盛線は横だけの細い線で、0 の線だけを濃くする。
 * - 値の表示は最大の棒 1 本だけ。ほかの値は、選択した位置の縦線とツールチップで読む。
 * - 指・マウス・左右の矢印キーのどれでも、同じツールチップが出る。Esc で閉じる。
 * - 縦のスクロールを止めない（touch-action: pan-y）。
 */
export function TrendChart({
	label,
	points,
	style,
	figures,
	height,
	labelEvery,
	isBar = points.length <= MAX_BARS,
	hasPast,
	marks,
	showAllValues = false,
}: {
	/** 読み上げの名前（«来店人数の推移»） */
	label: string;
	points: readonly TrendPoint[];
	style: MetricStyle;
	figures: Figures;
	height: number;
	/** 横軸の名前を何件ごとに書くか。省くと、重ならない間隔にする */
	labelEvery?: number;
	/** 時間帯のように、区切りが多くても線で結ばないもの */
	isBar?: boolean;
	hasPast: boolean;
	marks?: readonly ChartMark[];
	/** 印刷用。棒のすべてに値を書く */
	showAllValues?: boolean;
}) {
	const t = useT(analyticsMessages);
	const box = useRef<HTMLDivElement>(null);
	const clipId = useId();
	const [width, setWidth] = useState(640);
	const [active, setActive] = useState<number | null>(null);
	useEffect(() => {
		const element = box.current!;
		const observer = new ResizeObserver(([entry]) => {
			const next = Math.round(entry!.contentRect.width);
			// 隠れている間は幅が 0 になる。直前の幅のまま描いておく
			if (next > 0) setWidth(next);
		});
		observer.observe(element);
		return () => observer.disconnect();
	}, []);

	const { unit } = style;
	const count = points.length;
	const hasSubLabel = isBar && points.some((point) => point.subLabel);
	const bottom = (hasSubLabel ? 42 : 28) + (marks ? MARK_ROW : 0);
	const innerWidth = width - LEFT - RIGHT;
	const innerHeight = height - TOP - bottom;
	const base = TOP + innerHeight;
	const peak = Math.max(unit === "percent" ? 2 : 1, ...points.flatMap(({ value, past }) => [value ?? 0, past ?? 0]));
	const ticks = ticksOf(peak, unit !== "percent");
	const top = ticks.at(-1)!;
	const y = (value: number) => base - (value / top) * innerHeight;
	const step = isBar ? innerWidth / count : innerWidth / Math.max(1, count - 1);
	const x = (index: number) => LEFT + step * (isBar ? index + 0.5 : index);
	const barWidth = Math.min(24, Math.max(4, hasPast ? (step - 10) / 2 - 1 : step > 16 ? step * 0.62 : step - 3));
	const peakIndex = points.reduce((best, point, index) => ((point.value ?? 0) > (points[best]!.value ?? 0) ? index : best), 0);
	const needed = Math.max(1, Math.ceil((hasSubLabel ? 38 : 52) / step));
	// 日ごとの折れ線は、同じ曜日にそろえる
	const every = labelEvery ?? (!isBar && points[0]?.subLabel ? Math.ceil(needed / 7) * 7 : needed);
	const isLabelled = (index: number) => {
		if (isBar) return index % every === 0;
		if (index === count - 1) return true;
		// 右端の日付と重なる手前の 1 件は書かない
		return index % every === 0 && (count - 1 - index) * step >= 44;
	};
	const bar = (left: number, value: number | null, color: string) => {
		if (!value) return null;
		const tall = (value / top) * innerHeight;
		const round = Math.min(4, tall, barWidth / 2);
		return (
			<path
				d={`M${left} ${base}v${-(tall - round)}q0 ${-round} ${round} ${-round}h${barWidth - 2 * round}q${round} 0 ${round} ${round}v${tall - round}z`}
				fill={color}
			/>
		);
	};
	const line = (pick: (point: TrendPoint) => number | null) => {
		const steps = points.flatMap((point, index) => {
			const value = point.isClosed ? null : pick(point);
			return value === null ? [] : [`${x(index).toFixed(1)} ${y(value).toFixed(1)}`];
		});
		// 記録が 1 点だけのときは、長さ 0 の線を引いて点にする
		return steps.length === 1 ? `${steps[0]}L${steps[0]}` : steps.join("L");
	};

	const pointAt = (event: PointerEvent) => {
		const left = event.clientX - box.current!.getBoundingClientRect().left - LEFT;
		const index = isBar ? Math.floor(left / step) : Math.round(left / step);
		setActive(Math.max(0, Math.min(count - 1, index)));
	};
	const onKeyDown = (event: KeyboardEvent) => {
		if (event.key === "Escape") return setActive(null);
		const move = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
		if (!move) return;
		event.preventDefault();
		setActive((now) => Math.max(0, Math.min(count - 1, now === null ? (move > 0 ? 0 : count - 1) : now + move)));
	};
	const shown = active === null ? undefined : points[active];
	/** 横に重なる写真は、並びの先頭のものだけを出す。全部の名前はツールチップに書く */
	const placed: { mark: ChartMark; left: number }[] = [];
	for (const mark of marks ?? []) {
		const index = points.findIndex(({ key }) => key === mark.date);
		if (index < 0) continue;
		const left = Math.min(width - RIGHT - 24, Math.max(LEFT, x(index) - 12));
		if (placed.every((other) => Math.abs(other.left - left) >= 26)) placed.push({ mark, left });
	}
	const area = line(({ value }) => value);
	return (
		<div
			ref={box}
			role="group"
			tabIndex={0}
			aria-label={`${label}。${t("trendHelp")}`}
			className="relative touch-pan-y rounded-s"
			style={{ height }}
			onPointerMove={pointAt}
			onPointerDown={pointAt}
			onPointerLeave={() => setActive(null)}
			onBlur={() => setActive(null)}
			onKeyDown={onKeyDown}>
			<svg aria-hidden viewBox={`0 0 ${width} ${height}`} className="block h-full w-full overflow-visible text-sub">
				{!isBar &&
					points.map(
						(point, index) =>
							point.isWeekend && (
								<rect
									key={point.key}
									x={Math.max(LEFT, x(index) - step / 2)}
									y={TOP}
									width={Math.min(width - RIGHT, x(index) + step / 2) - Math.max(LEFT, x(index) - step / 2)}
									height={innerHeight}
									fill="var(--chart-band)"
								/>
							),
					)}
				{unit !== "percent" && (
					<text x={LEFT - 8} y={TOP - 10} textAnchor="end" fontSize={11} fill="var(--ink-3)">
						{t("axisUnit", { unit: t(`unit_${unit === "money" ? "yen" : unit}`).trim() })}
					</text>
				)}
				{ticks.map((tick, index) => (
					<g key={tick}>
						<line
							x1={LEFT}
							x2={width - RIGHT}
							y1={y(tick)}
							y2={y(tick)}
							stroke={index === 0 ? "var(--chart-base)" : "var(--chart-tick)"}
							shapeRendering="crispEdges"
						/>
						<text x={LEFT - 8} y={y(tick) + 4} textAnchor="end" fill="var(--ink-3)">
							{figures.axis(unit, tick)}
						</text>
					</g>
				))}
				{points.map(
					(point, index) =>
						isLabelled(index) && (
							<g key={point.key}>
								<text
									x={x(index)}
									y={height - bottom + 18}
									textAnchor={isBar ? "middle" : index === 0 ? "start" : index === count - 1 ? "end" : "middle"}
									fill={isBar ? "var(--ink)" : "var(--ink-3)"}>
									{point.label}
								</text>
								{hasSubLabel && (
									<text x={x(index)} y={height - bottom + 34} textAnchor="middle" fill="var(--ink-3)">
										{point.subLabel}
									</text>
								)}
								{!isBar && index > 0 && index < count - 1 && (
									<line x1={x(index)} x2={x(index)} y1={base} y2={base + 4} stroke="var(--chart-base)" />
								)}
							</g>
						),
				)}
				{isBar ? (
					<>
						{active !== null && (
							<rect
								x={x(active) - step / 2}
								y={TOP}
								width={step}
								height={innerHeight}
								fill="var(--chart-hover)"
							/>
						)}
						{points.map((point, index) => {
							if (point.isClosed) {
								return (
									<text key={point.key} x={x(index)} y={base - 8} textAnchor="middle" fill="var(--ink-3)">
										{t("closed")}
									</text>
								);
							}
							const left = hasPast ? x(index) + 1 : x(index) - barWidth / 2;
							return (
								<g key={point.key}>
									{hasPast && bar(x(index) - barWidth - 1, point.past, "var(--chart-past)")}
									{bar(left, point.value, "var(--chart)")}
									{!!point.value && (showAllValues || index === peakIndex) && (
										<text
											x={left + barWidth / 2}
											y={y(point.value) - 6}
											textAnchor="middle"
											fontWeight={700}
											fill="var(--ink)">
											{figures.axis(unit, Math.round(point.value * 10) / 10)}
										</text>
									)}
								</g>
							);
						})}
					</>
				) : (
					<>
						{hasPast && (
							<path
								d={`M${line(({ past }) => past)}`}
								fill="none"
								stroke="var(--chart-past-line)"
								strokeWidth={1.5}
								strokeLinejoin="round"
							/>
						)}
						{area && !hasPast && (
							<path
								d={`M${area}L${area.split("L").at(-1)!.split(" ")[0]} ${base}L${area.split(" ")[0]} ${base}z`}
								fill="var(--chart-area)"
							/>
						)}
						{area && (
							<path
								d={`M${area}`}
								fill="none"
								stroke="var(--chart)"
								strokeWidth={2}
								strokeLinejoin="round"
								strokeLinecap="round"
							/>
						)}
						{shown && (
							<>
								<line x1={x(active!)} x2={x(active!)} y1={TOP} y2={base} stroke="var(--ink-3)" />
								{!shown.isClosed && hasPast && shown.past !== null && (
									<circle
										cx={x(active!)}
										cy={y(shown.past)}
										r={4}
										fill="var(--chart-base)"
										stroke="var(--surface)"
										strokeWidth={2}
									/>
								)}
								{!shown.isClosed && shown.value !== null && (
									<circle
										cx={x(active!)}
										cy={y(shown.value)}
										r={5}
										fill="var(--chart)"
										stroke="var(--surface)"
										strokeWidth={2}
									/>
								)}
							</>
						)}
					</>
				)}
				{marks && (
					<g>
						<line x1={0} x2={width} y1={height - bottom + 30} y2={height - bottom + 30} stroke="var(--line)" />
						<text x={LEFT - 8} y={height - bottom + 56} textAnchor="end" fill="var(--ink-3)">
							{t("posts")}
						</text>
						{placed.map(({ mark, left }) => {
							const place = height - bottom + 36;
							const id = `${clipId}-${mark.key}`;
							return (
								<g key={mark.key}>
									<title>{`${shortDay(mark.date)} ${mark.name}`}</title>
									<clipPath id={id}>
										<rect x={left} y={place} width={24} height={32} rx={3} />
									</clipPath>
									<rect x={left} y={place} width={24} height={32} rx={3} fill="var(--surface-3)" />
									{mark.imageUrl && (
										<image
											href={mark.imageUrl}
											x={left}
											y={place}
											width={24}
											height={32}
											preserveAspectRatio="xMidYMid slice"
											clipPath={`url(#${id})`}
										/>
									)}
								</g>
							);
						})}
					</g>
				)}
			</svg>
			<div aria-live="polite" aria-atomic className="contents">
				{shown && (
					<Tooltip
						point={shown}
						posted={(marks ?? []).filter(({ date }) => date === shown.key).map(({ name }) => name)}
						style={style}
						figures={figures}
						hasPast={hasPast}
						left={x(active!) + (isBar ? step / 2 : 14)}
						right={width - x(active!) + (isBar ? step / 2 : 14)}
						width={width}
					/>
				)}
			</div>
		</div>
	);
}

const TIP_WIDTH = 220;
function Tooltip({
	point,
	posted,
	style,
	figures,
	hasPast,
	left,
	right,
	width,
}: {
	point: TrendPoint;
	posted: readonly string[];
	style: MetricStyle;
	figures: Figures;
	hasPast: boolean;
	left: number;
	right: number;
	width: number;
}) {
	const t = useT(analyticsMessages);
	// 右に入らなければ、選択した位置の左に出す。どちらにも入らない狭い画面では、画面の端にそろえる
	const place = left + TIP_WIDTH <= width ? { left } : right + TIP_WIDTH <= width ? { right } : { right: 0 };
	return (
		<div
			className="pointer-events-none absolute z-10 min-w-[150px] rounded-m bg-surface px-3 py-2.5 text-sub whitespace-nowrap shadow-e2"
			style={{ ...place, top: TOP + 4, maxWidth: width }}>
			<p className="mb-1 text-ink-3">{point.title}</p>
			{posted.length > 0 && (
				<p className="mb-1 max-w-52 whitespace-normal text-ink-2">
					{t("posted", { names: posted.join(t("comma")) })}
				</p>
			)}
			{point.isClosed ? (
				<strong className="text-data">{t("closed")}</strong>
			) : (
				<div className="grid grid-cols-[14px_auto_auto] items-center justify-start gap-x-1.5 leading-5">
					<span aria-hidden className="h-[3px] rounded-[1px] bg-(--chart)" />
					<strong className="col-span-2 text-data">{figures.text(style.unit, point.value)}</strong>
					{hasPast && (
						<>
							<span aria-hidden className="h-[3px] rounded-[1px] bg-(--chart-past-line)" />
							<span className="text-data">{figures.text(style.unit, point.past)}</span>
							<span className="text-ink-3">{point.pastTitle}</span>
							<span className="col-span-2 col-start-2">
								<Delta change={figures.change(style, point.value, point.past)} />
							</span>
						</>
					)}
				</div>
			)}
		</div>
	);
}
