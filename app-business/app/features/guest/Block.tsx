import type { ReactNode } from "react";

/** 客のページの 1 まとまり。枠で囲まず、見出しと余白で分ける */
export function Block({ title, aside, children }: { title: string; aside?: string; children: ReactNode }) {
	return (
		<section className="flex flex-col gap-2.5">
			<h2 className="flex items-baseline gap-3 text-section font-bold">
				{title}
				{aside && <span className="text-note font-normal text-ink-3">{aside}</span>}
			</h2>
			{children}
		</section>
	);
}
