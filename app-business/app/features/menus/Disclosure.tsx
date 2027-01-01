import { ChevronDown } from "lucide-react";
import type { ReactNode } from "react";

/** 使用頻度の低い項目を閉じておく。閉じた状態でも、設定した内容は summary で確認できる */
export function Disclosure({
	title,
	summary,
	note,
	isOpen,
	children,
}: {
	title: string;
	/** 設定した内容。中の入力欄と同じ内容になるため、開いたときに隠す画面がある（DishDetails） */
	summary?: ReactNode;
	/** 開いた後も表示する案内 */
	note?: ReactNode;
	/** 最初から開いておく */
	isOpen?: boolean;
	children: ReactNode;
}) {
	return (
		<details open={isOpen} className="border-t border-line">
			<summary className="flex min-h-14 list-none items-center gap-3 py-2 [&::-webkit-details-marker]:hidden">
				<span className="flex min-w-0 flex-1 flex-col">
					<span className="text-body font-semibold">{title}</span>
					{summary && (
						<span data-summary className="line-clamp-2 text-note text-ink-3">
							{summary}
						</span>
					)}
					{note && <span className="text-note text-ink-3">{note}</span>}
				</span>
				{/* 入れ子にした場合に、外側の開閉で内側の向きが変わらないように、直接の親だけを見る */}
				<ChevronDown aria-hidden className="size-5 shrink-0 text-ink-3 [details[open]>summary>&]:rotate-180" />
			</summary>
			<div className="flex flex-col gap-5 pt-1 pb-5">{children}</div>
		</details>
	);
}
