import type { ReactNode } from "react";
import { cx } from "../../lib/cx";
import { STATUS_LABEL, type FeatureStatus } from "./config";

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

type Source = { src: string; width: number; height: number };
/** 製品の画面の画像。phone を渡すと、幅の狭い画面ではスマートフォンで撮った画像に切り替える */
export function Shot({
	src,
	width,
	height,
	srcSet,
	sizes,
	phone,
	alt,
	fill,
	className,
}: Source & {
	srcSet?: string;
	sizes?: string;
	phone?: Source;
	alt: string;
	/** 親の枠の大きさに合わせ、はみ出す所を切り落とす。値は残す側 */
	fill?: "top" | "bottom";
	className?: string;
}) {
	return (
		<picture>
			{phone && <source media="(max-width: 767px)" srcSet={phone.src} width={phone.width} height={phone.height} />}
			<img
				src={src}
				srcSet={srcSet}
				sizes={sizes}
				width={width}
				height={height}
				alt={alt}
				loading="lazy"
				decoding="async"
				className={cx(
					"w-full rounded-l border border-line-strong bg-surface",
					fill ? "h-full object-cover" : "h-auto",
					fill === "bottom" ? "object-bottom" : "object-top",
					className,
				)}
			/>
		</picture>
	);
}

/** 写真。生成した画像なので、ページの下に「写真はイメージです」と表示している */
export function Photo({
	name,
	widths,
	width,
	height,
	sizes,
	alt,
	className,
}: {
	name: string;
	widths: readonly number[];
	width: number;
	height: number;
	sizes: string;
	alt: string;
	className?: string;
}) {
	return (
		<img
			src={`/lp/photo-${name}-${widths.at(-1)}.webp`}
			srcSet={widths.map((size) => `/lp/photo-${name}-${size}.webp ${size}w`).join(", ")}
			sizes={sizes}
			width={width}
			height={height}
			alt={alt}
			loading="lazy"
			decoding="async"
			className={cx("h-auto w-full rounded-l bg-surface-2 object-cover", className)}
		/>
	);
}

export function StatusLabel({ status }: { status: FeatureStatus }) {
	return (
		<span
			className={cx(
				"inline-block rounded-s border px-2 py-0.5 text-note font-bold whitespace-nowrap",
				status === "live" ? "border-ink text-ink" : "border-dashed border-line-input text-ink-3",
			)}>
			{STATUS_LABEL[status]}
		</span>
	);
}
