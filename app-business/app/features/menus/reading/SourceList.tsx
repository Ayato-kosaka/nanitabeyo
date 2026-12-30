import { FileText, Image, Table2, X } from "lucide-react";
import { useState } from "react";
import { useT } from "../../../lib/i18n";
import { Button, ConfirmDialog, IconButton } from "../../../ui";
import { readingMessages } from "./messages";
import type { Reading, Source } from "./useReading";

const ICONS = { text: FileText, table: Table2 } as const;

/** 読み取った写真・文章・ファイルと、1 件ずつの状態。失敗した写真だけを再度読み取れる */
export function SourceList({ reading }: { reading: Reading }) {
	const t = useT(readingMessages);
	const [removing, setRemoving] = useState<Source | null>(null);
	/** このブラウザでは表示できない形式の写真（HEIC など）。読み取りは送信の後に行うため、影響しない */
	const [unseen, setUnseen] = useState<ReadonlySet<string>>(new Set());
	const { sources, isReading } = reading;
	const photos = sources.filter(({ kind }) => kind === "photo");
	const done = photos.filter(({ state }) => state === "done" || state === "failed").length;
	return (
		<section aria-label={t("sources")} className="flex flex-col gap-3">
			{isReading && (
				<div className="flex flex-col gap-1.5">
					<p role="status" className="text-body font-semibold">
						{t("reading", { done, total: photos.length })}
					</p>
					<progress
						aria-label={t("state_reading")}
						value={done}
						max={photos.length}
						className="h-2 w-full max-w-[480px] accent-cta"
					/>
					<p className="text-note text-ink-3">{t("readingHint")}</p>
				</div>
			)}
			<ul className="grid gap-x-6 @min-[760px]:grid-cols-2 @min-[1120px]:grid-cols-3">
				{sources.map((source) => {
					const Icon =
						source.kind !== "photo" ? ICONS[source.kind] : source.url && unseen.has(source.url) ? Image : null;
					const warning = source.problem
						? t(`problem_${source.problem}`)
						: source.warnings.map((one) => t(`warn_${one}`)).join("、") || source.note;
					return (
						<li key={source.id} className="flex items-center gap-3 border-b border-line py-2">
							{source.url && !unseen.has(source.url) && (
								<img
									src={source.url}
									alt=""
									onError={() => setUnseen((all) => new Set(all).add(source.url!))}
									className="size-12 shrink-0 rounded-s bg-surface-2 object-cover"
								/>
							)}
							{Icon && (
								<span className="flex size-12 shrink-0 items-center justify-center rounded-s bg-surface-2">
									<Icon aria-hidden className="size-5 text-ink-3" />
								</span>
							)}
							<div className="flex min-w-0 flex-1 flex-col">
								<span className="truncate text-body font-semibold">{source.label}</span>
								{source.state === "failed" ? (
									<span role="alert" className="text-note font-semibold text-danger">
										{source.error}
									</span>
								) : (
									<span className="text-note text-ink-3">
										{t(`state_${source.state}`, { n: source.itemCount ?? 0 })}
									</span>
								)}
								{warning && <span className="text-note text-warn">{warning}</span>}
							</div>
							{source.state === "failed" && <Button onClick={() => reading.retry(source)}>{t("retry")}</Button>}
							{source.state !== "reading" && (
								<IconButton
									label={t("removeSource", { name: source.label })}
									onClick={() => (source.itemCount ? setRemoving(source) : reading.removeSource(source))}>
									<X aria-hidden className="size-5" />
								</IconButton>
							)}
						</li>
					);
				})}
			</ul>
			{removing && (
				<ConfirmDialog
					isOpen
					onClose={() => setRemoving(null)}
					onConfirm={() => {
						reading.removeSource(removing);
						setRemoving(null);
					}}
					title={t("removeSourceTitle", { name: removing.label })}
					body={t("removeSourceBody", { n: removing.itemCount ?? 0 })}
					confirmLabel={t("removeSourceConfirm")}
				/>
			)}
		</section>
	);
}
