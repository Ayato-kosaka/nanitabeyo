import type { ReactNode } from "react";
import { cx } from "../../lib/cx";
import { useT } from "../../lib/i18n";
import { useIsPhone } from "../ledger/useMediaQuery";
import type { Figures, MetricStyle } from "./format";
import { analyticsMessages } from "./messages";
import { ActionLink, Delta, Failure, Message, Note, Segment, TABLE, type FailureProps } from "./parts";
import { MAX_BARS, TrendChart, type ChartMark } from "./TrendChart";
import type { TrendPoint } from "./series";

type Legend = { current: string; past: string | null; hasWeekend?: boolean };

/** 指標の帯のすぐ下に続くグラフ。凡例・グラフと表の切替・定義の 1 行を持つ */
export function ChartPanel({
	label,
	points,
	style,
	figures,
	height,
	phoneHeight = 232,
	legend,
	pastHead,
	isTable,
	onTable,
	tools,
	marks,
	about,
	empty,
	failure,
	isLoading,
	children,
}: {
	label: string;
	points: readonly TrendPoint[];
	style: MetricStyle;
	figures: Figures;
	height: number;
	phoneHeight?: number;
	legend: Legend;
	/** 比べる期間の名前。比べないなら null */
	pastHead: string | null;
	isTable: boolean;
	onTable: (isTable: boolean) => void;
	tools?: ReactNode;
	marks?: readonly ChartMark[];
	about: string;
	/** 記録が 1 件も無い期間 */
	empty?: { title: string; body: string; to: string | null; action: string } | null;
	failure?: FailureProps | null;
	isLoading: boolean;
	children?: ReactNode;
}) {
	const t = useT(analyticsMessages);
	const isPhone = useIsPhone();
	const tall = isPhone ? phoneHeight : height;
	const isBar = points.length <= MAX_BARS;
	const hasPast = pastHead !== null;
	const isOff = isLoading || !!failure || !!empty;
	return (
		<div className="px-6 pt-4 pb-5 max-md:px-4 max-md:pt-3 max-md:pb-4">
			<div
				className={cx(
					"mb-2 flex min-h-8 flex-wrap items-center justify-between gap-x-3 gap-y-2",
					isOff && "invisible",
				)}>
				<ul className="flex flex-wrap gap-x-4 text-sub text-ink-2">
					<Key className={isBar ? BAR_KEY : LINE_KEY} color="var(--chart)">
						{legend.current}
					</Key>
					{legend.past && (
						<Key className={isBar ? BAR_KEY : LINE_KEY} color={isBar ? "var(--chart-past)" : "var(--chart-past-line)"}>
							{legend.past}
						</Key>
					)}
					{legend.hasWeekend && !isBar && !isTable && (
						<Key className={cx(BAR_KEY, "border border-line-strong")} color="var(--chart-band)">
							{t("weekend")}
						</Key>
					)}
				</ul>
				<div className={cx("flex gap-2 print:hidden", !!tools && "max-md:w-full max-md:justify-between")}>
					{tools}
					<Segment
						label={t("view")}
						options={[
							{ value: "chart", label: t("chart") },
							{ value: "table", label: t("table") },
						]}
						value={isTable ? "table" : "chart"}
						onChange={(value) => onTable(value === "table")}
					/>
				</div>
			</div>
			{failure ? (
				<Failure {...failure} height={tall} isChart />
			) : isLoading ? (
				<ChartLoading height={tall} />
			) : empty ? (
				<Message
					height={tall}
					title={empty.title}
					body={empty.body}
					action={empty.to && <ActionLink to={empty.to}>{empty.action}</ActionLink>}
				/>
			) : isTable ? (
				<div style={{ minHeight: tall }}>
					<PointTable label={label} points={points} style={style} figures={figures} pastHead={pastHead} />
				</div>
			) : (
				<TrendChart
					label={t("trend", { metric: label })}
					points={points}
					style={style}
					figures={figures}
					height={tall}
					hasPast={hasPast}
					marks={marks}
				/>
			)}
			<Note className={cx("pt-3", isOff && "invisible")}>{about}</Note>
			{!isOff && children}
		</div>
	);
}

const BAR_KEY = "size-3 rounded-[2px]";
const LINE_KEY = "h-0.5 w-4 rounded-[1px]";
export const Key = ({ className, color, children }: { className: string; color: string; children: ReactNode }) => (
	<li className="inline-flex items-center gap-1.5 whitespace-nowrap">
		<span aria-hidden className={className} style={{ backgroundColor: color }} />
		{children}
	</li>
);

/** 目盛線だけを先に出す。値が来ても、面の高さと線の位置が変わらない */
function ChartLoading({ height }: { height: number }) {
	const t = useT(analyticsMessages);
	return (
		<div
			role="status"
			aria-label={t("loading")}
			className="flex flex-col justify-between pt-[22px] pr-2 pb-[42px] pl-12"
			style={{ height }}>
			{["a", "b", "c", "d"].map((line) => (
				<span key={line} className="h-px bg-(--chart-tick)" />
			))}
			<span className="h-px bg-(--chart-base)" />
		</div>
	);
}

/** グラフと同じ値の表 */
function PointTable({
	label,
	points,
	style,
	figures,
	pastHead,
}: {
	label: string;
	points: readonly TrendPoint[];
	style: MetricStyle;
	figures: Figures;
	pastHead: string | null;
}) {
	const t = useT(analyticsMessages);
	return (
		<div className="max-h-80 overflow-auto" tabIndex={0} role="group" aria-label={label}>
			<table className={TABLE}>
				<thead>
					<tr>
						<th scope="col">{t("date")}</th>
						<th scope="col">{label}</th>
						{pastHead && <th scope="col">{pastHead}</th>}
						{pastHead && <th scope="col">{t("change")}</th>}
					</tr>
				</thead>
				<tbody>
					{points.map((point) => (
						<tr key={point.key}>
							<td>{point.title}</td>
							{point.isClosed ? (
								<td colSpan={pastHead ? 3 : 1} className="text-ink-3">
									{t("closed")}
								</td>
							) : (
								<>
									<td>{figures.text(style.unit, point.value)}</td>
									{pastHead && <td>{figures.text(style.unit, point.past)}</td>}
									{pastHead && (
										<td>
											<Delta change={figures.change(style, point.value, point.past)} />
										</td>
									)}
								</>
							)}
						</tr>
					))}
				</tbody>
			</table>
		</div>
	);
}
