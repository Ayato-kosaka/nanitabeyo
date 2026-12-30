import { ExternalLink } from "lucide-react";
import { useT } from "../../../lib/i18n";
import { Button } from "../../../ui";
import { useCopy } from "../copy";
import { commonMessages } from "../messages";

/** 予約ページ・店ページの URL。写す・開くの 2 つだけ。人が開くページでない URL は、開くを出さない */
export function UrlRow({ url, openLabel }: { url: string; openLabel?: string }) {
	const t = useT(commonMessages);
	const copy = useCopy();
	return (
		<div className="flex flex-wrap items-center gap-2">
			<code className="min-w-0 flex-1 basis-60 rounded-m border border-line-strong bg-surface-2 px-3 py-2.5 text-note break-all">
				{url}
			</code>
			<Button onClick={() => void copy(url)}>{t("copy")}</Button>
			{openLabel && (
				<a
					href={url}
					target="_blank"
					rel="noreferrer"
					className="inline-flex min-h-tap items-center gap-1.5 px-2 text-body font-medium text-link hover-fine:underline hover-fine:underline-offset-4">
					{openLabel}
					<ExternalLink aria-hidden className="size-4" />
				</a>
			)}
		</div>
	);
}
