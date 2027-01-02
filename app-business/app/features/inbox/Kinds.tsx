import { useT } from "../../lib/i18n";
import { Badge } from "../../ui";
import { toneOf, type Attention } from "./attention";
import { kindMessages } from "./messages";

/** 種別のラベル。1 組の予約に対応が 2 つあるときは、2 つ並べる。長い名称は 2 行に折る */
export function Kinds({ attention }: { attention: Pick<Attention, "kinds" | "isDueToday"> }) {
	const t = useT(kindMessages);
	return (
		<span className="flex flex-wrap gap-1 [&>*]:max-w-full [&>*]:shrink! [&>*]:py-0.5 [&>*]:leading-[18px] [&>*]:text-balance [&>*]:whitespace-normal!">
			{attention.kinds.map((kind) => (
				<Badge key={kind} tone={toneOf(attention)}>
					{t(kind)}
				</Badge>
			))}
		</span>
	);
}
