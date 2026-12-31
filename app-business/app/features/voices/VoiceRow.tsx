import type { Voice } from "@shared/contracts/voices";
import { ExternalLink, Star } from "lucide-react";
import { useState } from "react";
import { cx } from "../../lib/cx";
import { useT } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { Badge, Button } from "../../ui";
import { FlagDialog } from "./FlagDialog";
import { voiceMessages } from "./messages";
import { ReplySheet } from "./ReplySheet";
import { useDay } from "./useVoices";

export function Stars({ rating }: { rating: number }) {
	const t = useT(voiceMessages);
	return (
		<span role="img" aria-label={t("rating", { n: rating })} className="inline-flex items-center gap-0.5">
			{[1, 2, 3, 4, 5].map((n) => (
				<Star
					key={n}
					aria-hidden
					className={cx("size-4", n <= Math.round(rating) ? "fill-warn text-warn" : "text-line-strong")}
				/>
			))}
			<span aria-hidden className="pl-1 text-note font-bold">
				{rating}
			</span>
		</span>
	);
}

/** 口コミ・投稿の 1 件と、店舗の返信。写真・動画の投稿には返信できない */
export function VoiceRow({ voice, canPublish }: { voice: Voice; canPublish: boolean }) {
	const t = useT(voiceMessages);
	const day = useDay();
	const { canPress, isSharedDevice } = useStore();
	const [open, setOpen] = useState<"reply" | "flag" | null>(null);
	const canReply = canPress("post:reply");
	const { reply } = voice;
	return (
		<li className="flex flex-col gap-3 py-4">
			<div className="flex gap-3">
				{voice.thumbnailUrl && (
					<img
						src={voice.thumbnailUrl}
						alt=""
						loading="lazy"
						decoding="async"
						referrerPolicy="no-referrer"
						className="aspect-4/5 w-20 shrink-0 self-start rounded-m bg-surface-3 object-cover"
					/>
				)}
				<div className="flex min-w-0 flex-1 flex-col gap-1">
					<p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-note text-ink-3">
						{voice.rating !== null && <Stars rating={voice.rating} />}
						<span className="font-semibold [overflow-wrap:anywhere] text-ink-2">{voice.authorName ?? t("noName")}</span>
						<span>{day(voice.createdMs)}</span>
						{voice.dishName && <span>{voice.dishName}</span>}
						{voice.isFlagged && <Badge tone="warn">{t("flagged")}</Badge>}
					</p>
					{voice.comment ? (
						<p className="max-w-[60ch] text-body [overflow-wrap:anywhere] whitespace-pre-line">{voice.comment}</p>
					) : (
						<p className="text-body text-ink-3">{t("noComment")}</p>
					)}
					{voice.url && (
						<a
							href={voice.url}
							target="_blank"
							rel="noreferrer"
							className="inline-flex min-h-tap w-fit items-center gap-1 text-note font-semibold underline">
							{t("openPost")}
							<ExternalLink aria-hidden className="size-4" />
						</a>
					)}
				</div>
			</div>
			{reply && (
				<div className="rounded-m bg-surface-2 px-3.5 py-3">
					<p className="flex flex-wrap gap-x-2 text-note text-ink-3">
						<span className="font-semibold text-ink-2">{t("replyLabel")}</span>
						<span>{t("replyDate", { date: day(reply.updatedMs) })}</span>
					</p>
					<p className="max-w-[60ch] text-body [overflow-wrap:anywhere] whitespace-pre-line">{reply.body}</p>
				</div>
			)}
			{canReply && (
				<div className="flex flex-wrap items-center gap-2">
					{canPublish && voice.kind === "review" && (
						<Button
							aria-label={`${voice.authorName ?? t("noName")} ${t(reply ? "editReply" : "reply")}`}
							onClick={() => setOpen("reply")}>
							{t(reply ? "editReply" : "reply")}
						</Button>
					)}
					{!voice.isFlagged && !isSharedDevice && (
						<Button variant="quiet" onClick={() => setOpen("flag")}>
							{t("flag")}
						</Button>
					)}
				</div>
			)}
			{open === "reply" && <ReplySheet voice={voice} onClose={() => setOpen(null)} />}
			{open === "flag" && <FlagDialog voice={voice} onClose={() => setOpen(null)} />}
		</li>
	);
}
