import type { ReactNode } from "react";
import { Link } from "react-router";
import { cx } from "../lib/cx";

export type ActivityTone = "ok" | "info" | "alert" | "neutral";
const DOTS: Record<ActivityTone, string> = {
	ok: "bg-dot-ok",
	info: "bg-dot-info",
	alert: "bg-alert",
	neutral: "bg-ink-4",
};
export type ActivityItem = {
	key: string;
	at: string;
	tone: ActivityTone;
	/** 対象。太字にして、主文の先頭に置く */
	subject: string;
	/** 対象を開く画面 */
	to?: string;
	/** 対象に続く文 */
	text: string;
	note?: ReactNode;
	/** 担当者または経路 */
	by?: string;
};

/** 点の色の凡例。履歴の面の最下段に置く */
export const ActivityLegend = ({ items }: { items: readonly { tone: ActivityTone; label: string }[] }) => (
	<ul className="flex flex-wrap gap-x-4 gap-y-1">
		{items.map((item) => (
			<li key={item.tone} className="flex items-center gap-1.5">
				<span aria-hidden className={cx("size-2 rounded-full", DOTS[item.tone])} />
				{item.label}
			</li>
		))}
	</ul>
);

/** 履歴。日時・色の点・主文と補足・担当者。色の意味は、必ず主文の文字にも書く */
export function Activity({ label, items }: { label: string; items: readonly ActivityItem[] }) {
	return (
		<ol aria-label={label} data-flush className="py-1.5">
			{items.map((item) => (
				<li
					key={item.key}
					className="grid grid-cols-[90px_8px_minmax(0,1fr)_auto] gap-x-5 border-t border-line-row px-[18px] py-[13px] first:border-t-0 max-md:grid-cols-[8px_minmax(0,1fr)] max-md:gap-x-3 max-md:px-4">
					<span className="text-sub leading-5 whitespace-nowrap text-ink-3 max-md:col-start-2">{item.at}</span>
					<span
						aria-hidden
						className={cx("mt-1.5 size-2 rounded-full max-md:col-start-1 max-md:row-start-1", DOTS[item.tone])}
					/>
					<span className="min-w-0 max-md:col-start-2">
						<span className="block text-data leading-5 text-ink">
							{item.to ? (
								<Link
									to={item.to}
									className="relative font-bold after:absolute after:-inset-x-1 after:-inset-y-3 pointer-coarse:after:-inset-y-3.5 hover-fine:text-link hover-fine:underline hover-fine:underline-offset-4">
									{item.subject}
								</Link>
							) : (
								<strong className="font-bold">{item.subject}</strong>
							)}
							{item.text}
						</span>
						{item.note && <span className="mt-0.5 block text-sub leading-[18px] text-ink-3">{item.note}</span>}
					</span>
					{item.by && (
						<span
							className={cx(
								"text-right text-sub leading-5 whitespace-nowrap text-ink-3 max-md:col-start-2 max-md:text-left",
								// スマホでは補足の真下に並ぶため、補足に含まれる経路を繰り返さない
								typeof item.note === "string" && item.note.endsWith(item.by) && "max-md:hidden",
							)}>
							{item.by}
						</span>
					)}
				</li>
			))}
		</ol>
	);
}
