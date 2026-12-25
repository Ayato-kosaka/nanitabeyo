import type { ReactNode } from "react";

/** 名称の横にボタンを置く行。幅が足りない端末ではボタンを次の行へ送り、名称を 1 文字ずつ折り返させない */
export function ActionRow({
	title,
	description,
	children,
}: {
	title: ReactNode;
	description?: ReactNode;
	children: ReactNode;
}) {
	return (
		<li className="flex min-h-14 flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2.5">
			<span className="flex min-w-0 flex-[1_1_14rem] flex-col">
				<span className="text-body font-semibold break-words text-ink">{title}</span>
				{description && <span className="text-note text-ink-3">{description}</span>}
			</span>
			<span className="flex flex-wrap gap-2">{children}</span>
		</li>
	);
}
