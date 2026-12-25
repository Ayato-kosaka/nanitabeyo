import type { ReactNode } from "react";
import { Link } from "react-router";
import { cx } from "../../lib/cx";
import { useT } from "../../lib/i18n";
import { isApiError } from "../../lib/api";
import type { Change } from "./format";
import { FRAME, filterButton, Page, TextLink } from "../../ui";
import { analyticsMessages } from "./messages";

/**
 * #2242 分析の画面を組む部品。
 *
 * 【設計】
 * - 題・パンくず・区分のタブ・面の枠は、ほかの画面と同じ部品（ui/Page・ui/surface）を使う。
 * - 2/3 と 1/3 の並びを基本にし、左に «推移»、右に «いま対応するもの» を置く。
 */
export const Frame = ({
	title,
	lead,
	updated,
	children,
}: {
	title: string;
	lead?: ReactNode;
	/** 集計した日時 */
	updated?: string | false;
	children: ReactNode;
}) => (
	<div className="min-h-full text-data print:hidden">
		<Page title={title} lead={lead} updated={updated || undefined}>
			{children}
		</Page>
	</div>
);

/** 左 2/3・右 1/3。iPad を縦に持つ幅では、指標が入らないので縦に積む */
export const Split = ({ children }: { children: ReactNode }) => (
	<div className="mb-4 grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(300px,1fr)] xl:grid-cols-[minmax(0,2fr)_minmax(320px,1fr)]">
		{children}
	</div>
);
export const Thirds = ({ children }: { children: ReactNode }) => (
	<div className="mb-4 grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-3">{children}</div>
);
/** 1/3 の列に面を 2 枚積む。下の面で高さをそろえる */
export const Stack = ({ children }: { children: ReactNode }) => (
	<div className="flex min-w-0 flex-col gap-4 [&>section:last-child]:flex-1">{children}</div>
);

export function Panel({
	title,
	aside,
	className,
	children,
}: {
	/** 省くのは、指標の帯が見出しの代わりになる面だけ */
	title?: string;
	aside?: ReactNode;
	className?: string;
	children: ReactNode;
}) {
	return (
		<section className={cx(FRAME, "min-w-0", className)}>
			{title && (
				<div
					className={cx(
						"flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-line px-[18px] py-1.5 max-md:px-4",
						aside ? "min-h-14" : "min-h-[49px]",
					)}>
					<h2 className="text-section font-bold text-ink">{title}</h2>
					{aside && <div className="flex min-w-0 flex-wrap items-center gap-2">{aside}</div>}
				</div>
			)}
			{children}
		</section>
	);
}
export const PanelBody = ({ className, children }: { className?: string; children: ReactNode }) => (
	<div className={cx("px-[18px] pt-3.5 pb-4 max-md:px-4", className)}>{children}</div>
);

/** 見出しの右の «◯◯を開く» */
export const PanelLink = ({ to, children }: { to: string | null; children: ReactNode }) =>
	to && <TextLink to={to}>{children}</TextLink>;

/** 根拠の数値の直下に置く助言。1 つの面に 1 件まで。赤は、数値が悪いときだけ */
export const Advice = ({ text, action, isBad }: { text: ReactNode; action?: ReactNode; isBad?: boolean }) => (
	<div className="mt-3 flex items-center justify-between gap-3 border-t border-line pt-3 text-note">
		<span className={isBad ? "text-bad" : "text-ink-2"}>{text}</span>
		{action}
	</div>
);
export const SmallLink = ({ to, children }: { to: string | null; children: ReactNode }) =>
	to && (
		<Link to={to} className={filterButton}>
			{children}
		</Link>
	);

/** 増減。色は向きではなく、店舗にとっての良否。▲▼ と読み上げの文字を必ず併記する */
export function Delta({ change, className }: { change: Change | null; className?: string }) {
	const t = useT(analyticsMessages);
	if (!change) return null;
	const { direction, tone, text } = change;
	return (
		<span
			className={cx(
				"whitespace-nowrap",
				tone === "flat" ? "text-ink-3" : tone === "good" ? "font-bold text-good" : "font-bold text-bad",
				className,
			)}>
			{direction !== 0 && (
				<svg aria-hidden viewBox="0 0 8 6" className="mr-1 inline-block h-1.5 w-2 align-[1px]">
					<path fill="currentColor" d={direction > 0 ? "M4 0 8 6H0z" : "M4 6 0 0h8z"} />
				</svg>
			)}
			{text}
			{direction !== 0 && <span className="sr-only">{t(direction > 0 ? "increased" : "decreased")}</span>}
		</span>
	);
}

/** 面の先頭の、合計とその比べ方 */
export const Headline = ({ value, unit, children }: { value: string; unit: string; children?: ReactNode }) => (
	<div className="mb-2 flex flex-wrap items-baseline gap-x-3">
		<span className="text-value-2 leading-[38px] font-bold whitespace-nowrap text-ink-strong max-xl:text-value-m max-xl:leading-[34px]">
			{value}
			<small className="ml-1 text-data font-normal text-ink-3">{unit}</small>
		</span>
		{children && <span className="flex flex-wrap gap-x-2 text-sub text-ink-3">{children}</span>}
	</div>
);

/** 名前と値の行 */
export const Facts = ({ rows, className }: { rows: readonly { name: string; value: string }[]; className?: string }) => (
	<dl className={className}>
		{rows.map(({ name, value }) => (
			<div key={name} className="flex justify-between gap-3 leading-8">
				<dt>{name}</dt>
				<dd className="shrink-0">{value}</dd>
			</div>
		))}
	</dl>
);

/** 比率の線。表では名前の下に細く、スマートフォンの一覧では行の幅いっぱいに置く */
export const ShareLine = ({ share, isWide }: { share: number; isWide?: boolean }) => (
	<span
		aria-hidden
		className={cx("block rounded-r-[2px] bg-(--chart)", isWide ? "my-1.5 h-1.5" : "mt-[3px] h-[3px]")}
		style={{ width: `${share * 100}%` }}
	/>
);
/** 棒と値を 1 つの欄に並べる */
export const ShareCell = ({ share, children }: { share: number; children: ReactNode }) => (
	<span className="grid grid-cols-[minmax(0,1fr)_64px] items-center gap-3">
		<span aria-hidden className="block h-3.5 rounded-r-[3px] bg-(--chart)" style={{ width: `${share * 100}%` }} />
		<span>{children}</span>
	</span>
);
/** 最大の行を 1 とした比率。すべて 0 の表でも割れるようにする */
export const shareOf = (value: number, all: readonly number[]) => value / Math.max(1, ...all);

/** 分析の表。1 列目は左寄せ、ほかは右寄せの等幅の数字 */
export const TABLE =
	"w-full border-collapse text-data [&_td]:h-12 [&_td]:border-b [&_td]:border-line-row [&_td]:px-3 [&_td]:text-right [&_td]:whitespace-nowrap max-md:[&_td]:h-11 [&_td:first-child]:pl-0 [&_td:first-child]:text-left [&_td:last-child]:pr-0 [&_th]:h-9 [&_th]:border-b [&_th]:border-line [&_th]:px-3 [&_th]:text-right [&_th]:text-sub [&_th]:font-normal [&_th]:whitespace-nowrap [&_th]:text-ink-3 [&_th:first-child]:pl-0 [&_th:first-child]:text-left [&_th:last-child]:pr-0 [&_tbody_tr:last-child_td]:border-b-0";

export const Note = ({ children, className }: { children: ReactNode; className?: string }) => (
	<p className={cx("text-sub text-ink-3", className)}>{children}</p>
);

export const ActionButton = ({ onClick, children }: { onClick: () => void; children: ReactNode }) => (
	<button type="button" onClick={onClick} className={filterButton}>
		{children}
	</button>
);
export const ActionLink = ({ to, children }: { to: string; children: ReactNode }) => (
	<Link to={to} className={filterButton}>
		{children}
	</Link>
);

/** 面の中の知らせ（記録なし・読み込みの失敗・未連携）。面の高さは変えない */
export const Message = ({
	title,
	body,
	action,
	height,
}: {
	title?: string;
	body?: string;
	action?: ReactNode;
	height?: number;
}) => (
	<div
		className="flex flex-col items-center justify-center gap-3 py-6 text-center text-ink-2"
		style={height === undefined ? undefined : { minHeight: height }}>
		<p className="px-4">
			{title && <strong className="block font-bold text-ink">{title}</strong>}
			{body}
		</p>
		{action}
	</div>
);
/** 失敗した面だけに出す。ほかの面は表示を続ける */
export function Failure({ error, onRetry, height, isChart }: FailureProps) {
	const t = useT(analyticsMessages);
	const isOffline = isApiError(error) && error.kind === "offline";
	return (
		<div role="alert">
			<Message
				height={height}
				body={t(isOffline ? "failedOffline" : isChart ? "failed" : "failedList")}
				action={<ActionButton onClick={onRetry}>{t("retry")}</ActionButton>}
			/>
		</div>
	);
}
export type FailureProps = { error: unknown; onRetry: () => void; height?: number; isChart?: boolean };

/** 読み込み中の面。出てくるものと同じ高さの灰色の帯を置く。点滅させない */
export function Loading({ rows, className }: { rows: number; className?: string }) {
	const t = useT(analyticsMessages);
	return (
		<div role="status" aria-label={t("loading")} className={cx("flex flex-col", className)}>
			{Array.from({ length: rows }, (_, index) => (
				<span key={index} className="flex h-11 items-center">
					<span className="h-3 w-full rounded-s bg-segment" style={{ maxWidth: `${88 - index * 9}%` }} />
				</span>
			))}
		</div>
	);
}

/** 2〜3 個の切替。選択中は灰色の地と太字 */
export function Segment<T extends string>({
	label,
	options,
	value,
	onChange,
}: {
	label: string;
	options: readonly { value: T; label: string }[];
	value: T;
	onChange: (value: T) => void;
}) {
	return (
		<div role="group" aria-label={label} className="inline-flex shrink-0 rounded-m border border-line-btn">
			{options.map((option) => (
				<button
					key={option.value}
					type="button"
					aria-pressed={option.value === value}
					onClick={() => onChange(option.value)}
					className={cx(
						"relative h-8 border-line-btn px-3.5 text-note not-last:border-r first:rounded-l-[5px] last:rounded-r-[5px] after:absolute after:inset-x-0 after:-inset-y-1.5 max-md:px-3",
						option.value === value ? "bg-segment font-bold text-ink" : "text-ink-2 hover-fine:bg-quiet",
					)}>
					{option.label}
				</button>
			))}
		</div>
	);
}
