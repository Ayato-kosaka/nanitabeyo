import type { ReactNode } from "react";
import { cx } from "../../lib/cx";

export const ctaClass =
	"inline-flex min-h-[52px] items-center justify-center rounded-m bg-cta px-6 text-center text-section font-bold text-on-cta hover-fine:bg-cta-press";
export const subCtaClass =
	"inline-flex min-h-[52px] items-center justify-center rounded-m border border-line-input bg-surface px-6 text-center text-section font-bold hover-fine:bg-surface-2";
export const textLinkClass =
	"inline-flex min-h-tap items-center font-bold underline underline-offset-4 hover-fine:no-underline";

/** ページの 1 節。見出しは左揃え、節ごとの地の色は白と薄い灰の 2 つだけ */
export function Section({
	id,
	title,
	lead,
	isAlt,
	children,
}: {
	id?: string;
	title: ReactNode;
	lead?: ReactNode;
	isAlt?: boolean;
	children?: ReactNode;
}) {
	return (
		<section id={id} className={cx("scroll-mt-16", isAlt && "bg-canvas-alt")}>
			<div className="mx-auto max-w-wrap px-gutter py-section">
				<h2 className="max-w-[22em] text-h2 leading-title font-heavy">{title}</h2>
				{lead && <p className="mt-4 max-w-read text-ink-2">{lead}</p>}
				{children}
			</div>
		</section>
	);
}

/** 下の階層のページの先頭 */
export function PageHead({ title, lead, children }: { title: string; lead?: ReactNode; children?: ReactNode }) {
	return (
		<header className="mx-auto max-w-wrap px-gutter pt-10 lg:pt-16">
			<h1 className="text-h2 leading-title font-heavy">{title}</h1>
			{lead && <p className="mt-4 max-w-read text-ink-2">{lead}</p>}
			{children}
		</header>
	);
}
