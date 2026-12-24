import type { PolicyText } from "@shared/domain/paymentPolicy";

/** 客に見せるキャンセル料の表。店の見本と、客のカードの画面が、同じ部品で同じ文を出す */
export function PolicyTextView({ text, hasSummary = true }: { text: PolicyText; hasSummary?: boolean }) {
	return (
		<div className="flex flex-col gap-3 text-body">
			{hasSummary && <p className="font-semibold">{text.summary}</p>}
			{text.fees.length > 0 && (
				<dl className="divide-y divide-line border-y border-line">
					{text.fees.map(({ when, fee }) => (
						<div key={when} className="flex flex-wrap justify-between gap-x-4 gap-y-0.5 py-2">
							<dt className="text-ink-2">{when}</dt>
							<dd className="font-semibold">{fee}</dd>
						</div>
					))}
				</dl>
			)}
			{text.notes.length > 0 && (
				<ul className="flex list-disc flex-col gap-1 pl-5 text-note text-ink-2">
					{text.notes.map((note) => (
						<li key={note} className="break-words">
							{note}
						</li>
					))}
				</ul>
			)}
		</div>
	);
}
