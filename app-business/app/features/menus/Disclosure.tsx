import { ChevronDown } from "lucide-react";
import type { ReactNode } from "react";

/** たまにしか使わない項目をたたんでおく。閉じたままでも、何が入っているかは summary で分かる */
export function Disclosure({ title, summary, children }: { title: string; summary?: ReactNode; children: ReactNode }) {
	return (
		<details className="group border-t border-line">
			<summary className="flex min-h-14 list-none items-center gap-3 py-2 [&::-webkit-details-marker]:hidden">
				<span className="flex min-w-0 flex-1 flex-col">
					<span className="text-body font-semibold">{title}</span>
					{summary && <span className="text-note text-ink-3">{summary}</span>}
				</span>
				<ChevronDown aria-hidden className="size-5 shrink-0 text-ink-3 group-open:rotate-180" />
			</summary>
			<div className="flex flex-col gap-5 pt-1 pb-5">{children}</div>
		</details>
	);
}
