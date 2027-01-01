import type { Voice } from "@shared/contracts/voices";
import { ExternalLink, Star } from "lucide-react";
import { useState } from "react";
import { cx } from "../../lib/cx";
import { useT } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { Badge, Button } from "../../ui";
import { CommentsSheet } from "./CommentsSheet";
import { FlagDialog } from "./FlagDialog";
import { voiceMessages } from "./messages";
import { ReplySheet } from "./ReplySheet";
import { useDay, useIsNear, useVoiceComments, type ReplyVisibility } from "./useVoices";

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

/**
 * 口コミ・投稿の 1 件と、店舗の返信。写真・動画の投稿には返信できない。
 *
 * 【設計】一覧の応答にはコメントの件数が無いため、画面に近づいた口コミのコメントを読み、お客様のコメントがある口コミにだけ
 * 入口を示す。読み込めなかった場合は、無いとは示さず、開いて確認できる入口を示す。
 * お客様のコメントが削除されても、それに対する店舗の返信は残り、お客様に表示される。返信だけが残った場合と、最初のページに
 * お客様のコメントが無く続きがある場合も、件数を書かずに入口を示す。口コミへの直接の返信は、この行に表示しているため数えない。
 */
export function VoiceRow({
	voice,
	canPublish,
	visibility,
}: {
	voice: Voice;
	canPublish: boolean;
	visibility: ReplyVisibility;
}) {
	const t = useT(voiceMessages);
	const day = useDay();
	const { canPress, isSharedDevice } = useStore();
	const [open, setOpen] = useState<"reply" | "flag" | "comments" | null>(null);
	const canReply = canPress("post:reply");
	const { reply } = voice;
	const isReview = voice.kind === "review";
	const { ref, isNear } = useIsNear<HTMLLIElement>();
	const comments = useVoiceComments(voice.id, isReview && isNear);
	const first = comments.data?.pages[0];
	const count = first?.items.filter((comment) => !comment.isStore).length ?? 0;
	const hasMore = first !== undefined && first.nextCursor !== null;
	const hasReply = first?.items.some((comment) => comment.isStore && comment.replyToId !== null) ?? false;
	// 2 ページ目以降を読むまで、全体の件数は分からない
	const entry =
		count > 0
			? t(hasMore ? "openComments" : "openCommentsN", { n: count })
			: hasReply || hasMore
				? t("openReplies")
				: comments.error && !comments.data
					? t("openComments")
					: null;
	return (
		<li ref={ref} className="flex flex-col gap-3 py-4">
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
						<span>{t(reply.isPublished ? "replyDate" : "replyDateHidden", { date: day(reply.updatedMs) })}</span>
					</p>
					<p className="max-w-[60ch] text-body [overflow-wrap:anywhere] whitespace-pre-line">{reply.body}</p>
				</div>
			)}
			{entry && (
				<Button className="w-fit" onClick={() => setOpen("comments")}>
					{entry}
				</Button>
			)}
			{canReply && canPublish && !isReview && <p className="text-note text-ink-3">{t("noReplyToPost")}</p>}
			{canReply && (
				<div className="flex flex-wrap items-center gap-2 empty:hidden">
					{canPublish && isReview && (
						<Button
							aria-label={`${voice.authorName ?? t("noName")} ${t(reply ? "editReply" : "reply")}`}
							onClick={() => setOpen("reply")}>
							{t(reply ? "editReply" : "reply")}
						</Button>
					)}
					{!voice.isFlagged && !isSharedDevice && (
						<Button
							variant="quiet"
							className={cx(!(canPublish && isReview) && "-ml-3.5")}
							onClick={() => setOpen("flag")}>
							{t("flag")}
						</Button>
					)}
				</div>
			)}
			{open === "reply" && (
				<ReplySheet
					target={{ kind: "review", id: voice.id, authorName: voice.authorName, text: voice.comment, reply }}
					visibility={visibility}
					onClose={() => setOpen(null)}
				/>
			)}
			{open === "flag" && <FlagDialog target={voice} onClose={() => setOpen(null)} />}
			{open === "comments" && (
				<CommentsSheet voice={voice} visibility={visibility} canPublish={canPublish} onClose={() => setOpen(null)} />
			)}
		</li>
	);
}
