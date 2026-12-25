import { useT } from "../../../lib/i18n";
import { importMessages } from "./messages";

/** 件数の一覧。項目名が長いので、値を右へそろえる */
export function CountList({ items }: { items: readonly { label: string; count: number; isTotal?: boolean }[] }) {
	const t = useT(importMessages);
	return (
		<dl className="max-w-[36rem] divide-y divide-line border-y border-line">
			{items.map(({ label, count, isTotal }) => (
				<div key={label} className={`flex items-baseline justify-between gap-4 py-2.5 ${isTotal ? "font-bold" : ""}`}>
					<dt className="text-body">{label}</dt>
					<dd className="shrink-0 text-body tabular-nums">{t("countRows", { count })}</dd>
				</div>
			))}
		</dl>
	);
}
