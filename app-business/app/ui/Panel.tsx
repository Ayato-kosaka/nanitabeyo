import { useEffect, useRef, type ReactNode, type Ref } from "react";
import { cx } from "../lib/cx";
import { FRAME, SurfaceContext, useIsFormPage, useSurface } from "./surface";

/**
 * 白い面。見出し行（題・補足・右端の操作）と中身でできている。
 * 表と一覧は、面の端から端まで広がる（余白の打ち消しは app.css の panel-body）。
 */
export function Panel({
	id,
	ref,
	title,
	description,
	aside,
	footer,
	className,
	children,
}: {
	id?: string;
	ref?: Ref<HTMLElement>;
	title?: string;
	description?: ReactNode;
	/** 見出し行の右端に置く操作 */
	aside?: ReactNode;
	/** 最下段の補足（件数と取得時刻） */
	footer?: ReactNode;
	className?: string;
	children: ReactNode;
}) {
	// 入力の画面では、見出しと説明を左の列、入力を右の列に置く。入力欄を本文の幅いっぱいに伸ばさない
	const isSplit = useIsFormPage() && Boolean(title);
	return (
		<section
			id={id}
			ref={ref}
			className={cx(
				FRAME,
				"flex min-w-0 scroll-mt-24 flex-col",
				isSplit && "lg:grid lg:grid-cols-[minmax(0,1fr)_minmax(0,2.4fr)]",
				className,
			)}>
			{(title || aside) && (
				<div
					className={cx(
						"flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-line px-[18px] py-1.5 max-md:px-4",
						aside ? "min-h-14" : "min-h-[49px]",
						isSplit && "lg:content-start lg:items-start lg:border-r lg:border-b-0 lg:py-4",
					)}>
					<div className="flex min-w-[min(100%,10rem)] flex-1 flex-wrap items-baseline gap-x-2.5">
						{title && <h2 className="text-section font-bold text-ink">{title}</h2>}
						{description && <p className="text-sub text-ink-3">{description}</p>}
					</div>
					{aside && <div className="flex min-w-0 flex-wrap items-center gap-2">{aside}</div>}
				</div>
			)}
			<SurfaceContext value="panel">
				<div
					className={cx(
						"panel-body min-w-0 flex-1",
						isSplit && "lg:[&>:not([data-flush])]:max-w-[640px]",
						// 見出しの無い面では、表の見出し行の地が上の角の線に重なる
						!title && !aside && "overflow-hidden rounded-[inherit]",
					)}>
					{children}
				</div>
			</SurfaceContext>
			{footer && (
				<div
					className={cx(
						"flex min-h-10 flex-wrap items-center justify-between gap-x-3 border-t border-line px-[18px] py-1.5 text-sub text-ink-3 max-md:px-4",
						isSplit && "lg:col-span-2",
					)}>
					{footer}
				</div>
			)}
		</section>
	);
}

/** 主（2/3）と副（1/3）。副が無いときは、主を全幅にする */
export const MainAndSide = ({ main, side }: { main: ReactNode; side?: ReactNode }) => (
	<div className={cx("grid gap-x-4 gap-y-5", side && "lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]")}>
		{main}
		{side}
	</div>
);

/**
 * 画面の中のひとまとまり。画面の地の上では白い面になり、面や窓の中では見出しと余白だけで分ける。
 * id を付けると、ほかの画面から `#id` 付きのリンクでこの項目を開ける。中身は読み込んだ後に現れるため、
 * ブラウザーの標準の動作では先頭が表示されたままになる。現れたときに、この項目の位置まで動かす
 */
export function Section({
	id,
	title,
	description,
	aside,
	children,
	className,
}: {
	id?: string;
	title?: string;
	description?: ReactNode;
	aside?: ReactNode;
	children: ReactNode;
	className?: string;
}) {
	const surface = useSurface();
	const section = useRef<HTMLElement>(null);
	useEffect(() => {
		if (id && window.location.hash === `#${id}`) section.current?.scrollIntoView({ block: "start" });
	}, [id]);
	if (surface === "page") {
		return (
			<Panel id={id} ref={section} title={title} description={description} aside={aside} className={className}>
				{children}
			</Panel>
		);
	}
	return (
		<section
			id={id}
			ref={section}
			className={cx("flex scroll-mt-24 flex-col gap-3", surface === "plain" && "pb-8", className)}>
			{(title || aside) && (
				<div className="flex flex-wrap items-end justify-between gap-3">
					<div className="min-w-[min(100%,14rem)] flex-1">
						{title && <h2 className="text-section font-bold">{title}</h2>}
						{description && <p className="text-note text-ink-3">{description}</p>}
					</div>
					{aside}
				</div>
			)}
			{children}
		</section>
	);
}
