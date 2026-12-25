import type { ReactNode } from "react";

/**
 * 提案の面。計算で出せる事実を 1 つと、対象の一覧と、次の操作を示す。
 * 主語・結論の数字・根拠の順に 1 文で書き、結論の数字だけを大きくする。推測や、根拠の無い見込みは書かない。
 */
export function Suggestion({
	title,
	lead,
	figure,
	children,
	items,
	more,
	actions,
}: {
	title: string;
	/** 数字の前に置く主語（«12/27（日）の予約は»） */
	lead: string;
	/** 結論の数字（«33名»） */
	figure: string;
	/** 数字に続く文 */
	children: ReactNode;
	items: readonly { key: string; label: ReactNode; value: ReactNode }[];
	/** 一覧に入りきらない件数 */
	more?: string;
	/** 主ボタン（青）と副ボタン */
	actions: ReactNode;
}) {
	return (
		<section className="flex min-w-0 flex-col rounded-l border border-link-line bg-link-tint p-[18px] max-md:p-4">
			<h2 className="text-section font-bold text-ink">{title}</h2>
			<p className="mt-3 text-data leading-[21px] text-ink-2">
				{lead} <strong className="text-figure leading-[26px] font-bold text-ink-strong">{figure}</strong> {children}
			</p>
			<ul className="mt-3 rounded-l border border-link-line bg-surface px-3 py-1.5">
				{items.map((item) => (
					<li
						key={item.key}
						className="flex min-h-[37px] items-center justify-between gap-3 border-t border-dashed border-link-line px-1 text-data first:border-t-0">
						<span className="min-w-0 font-medium text-ink">{item.label}</span>
						<span className="shrink-0 font-medium text-caution-ink">{item.value}</span>
					</li>
				))}
				{more && (
					<li className="border-t border-dashed border-link-line py-2 text-center text-sub text-ink-3">{more}</li>
				)}
			</ul>
			<div className="mt-3 flex flex-wrap gap-2">{actions}</div>
		</section>
	);
}
