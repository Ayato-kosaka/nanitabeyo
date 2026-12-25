import type { SupportMessage } from "@shared/contracts/alerts";
import { cx } from "../../lib/cx";
import { useT } from "../../lib/i18n";
import type { useWhen } from "../org/when";
import { supportMessages } from "./messages";

/** やり取り。店舗の画面でも運営の画面でも同じ並び。どちらが書いたかは名前と地の色で分ける */
export function Messages({
	messages,
	when,
}: {
	messages: readonly SupportMessage[];
	when: ReturnType<typeof useWhen>;
}) {
	const t = useT(supportMessages);
	return (
		<ol className="flex flex-col gap-3">
			{messages.map((message) => (
				<li
					key={message.id}
					className={cx(
						"flex flex-col gap-1 rounded-m border border-line p-3.5",
						message.authorKind === "operator" && "bg-surface-2",
					)}>
					<span className="flex flex-wrap items-baseline justify-between gap-x-3 text-note text-ink-3">
						<span className="font-semibold text-ink-2">
							{message.authorKind === "member" && message.authorName
								? t("you", { name: message.authorName })
								: (message.authorName ?? t("support"))}
						</span>
						<time dateTime={message.createdAt}>{when.dateTime(message.createdAt)}</time>
					</span>
					<p className="text-body break-words whitespace-pre-line">{message.body}</p>
				</li>
			))}
		</ol>
	);
}
