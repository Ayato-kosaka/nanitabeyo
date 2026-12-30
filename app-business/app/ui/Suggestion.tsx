import type { ReactNode } from "react";
import { cx } from "../lib/cx";

/**
 * 提案の面。計算で出せる事実を 1 つと、対象の一覧と、次の操作を示す。
 * 主語・結論の数字・根拠の順に 1 文で書き、結論の数字だけを大きくする。推測や、根拠の無い見込みは書かない。
 */
export function Suggestion({
	title,
	description,
	lead,
	figure,
	children,
	listLabel,
	items,
	actions,
}: {
	title: string;
	/** 見出しの右の補足。何についての提案か */
	description?: string;
	/** 数字の前に置く主語（«12/27（日）の予約は»） */
	lead: string;
	/** 結論の数字（«33名»） */
	figure: string;
	/** 数字に続く文 */
	children: ReactNode;
	/** 一覧の見出し（読み上げにも使う） */
	listLabel?: string;
	/** isMarked は、提案の対象の行 */
	items: readonly { key: string; label: ReactNode; value: ReactNode; isMarked?: boolean }[];
	/** 主ボタン（青）と副ボタン */
	actions: ReactNode;
}) {
	return (
		<section className="flex min-w-0 flex-col rounded-l border border-link-line bg-link-tint p-[18px] max-md:p-4">
			<div className="flex flex-wrap items-baseline gap-x-2.5">
				<h2 className="text-section font-bold text-ink">{title}</h2>
				{description && <p className="text-sub text-ink-2">{description}</p>}
			</div>
			<p className="mt-3 text-data leading-[21px] text-ink-2">
				{lead} <strong className="text-figure leading-[26px] font-bold text-ink-strong">{figure}</strong> {children}
			</p>
			{listLabel && <p className="mt-3 -mb-1.5 text-sub text-ink-3">{listLabel}</p>}
			<ul aria-label={listLabel} className="mt-3 rounded-l border border-link-line bg-surface px-3 py-1.5">
				{items.map((item) => (
					<li
						key={item.key}
						className="flex min-h-[37px] items-center justify-between gap-3 border-t border-dashed border-link-line px-1 text-data first:border-t-0">
						<span className="min-w-0 font-medium text-ink">{item.label}</span>
						<span className={cx("shrink-0 font-medium", item.isMarked ? "text-caution-ink" : "text-ink-2")}>
							{item.value}
						</span>
					</li>
				))}
			</ul>
			<div className="mt-3 flex flex-wrap gap-2">{actions}</div>
		</section>
	);
}
