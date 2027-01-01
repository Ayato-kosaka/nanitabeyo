import type { Voice, VoiceComment } from "@shared/contracts/voices";
import { useState } from "react";
import { cx } from "../../lib/cx";
import { useT } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { Badge, Button, ConfirmDialog, ErrorState, Notice, Sheet, showToast, SkeletonRows } from "../../ui";
import { FlagDialog } from "./FlagDialog";
import { voiceMessages } from "./messages";
import { ReplySheet } from "./ReplySheet";
import { useDay, useVoiceActions, useVoiceComments, type ReplyVisibility } from "./useVoices";

/**
 * 口コミに付いたお客様のコメントと、店舗の返信。古い順に表示する。
 *
 * 【設計】利用者のコメントには返信と通報、店舗の返信には削除だけを置く（店舗は、利用者のコメントを削除できない）。
 * 返信と通報は、重ねずに同じ場所で切り替え、閉じるとこの一覧に戻る。
 */
export function CommentsSheet({
	voice,
	visibility,
	canPublish,
	onClose,
}: {
	voice: Voice;
	visibility: ReplyVisibility;
	canPublish: boolean;
	onClose: () => void;
}) {
	const t = useT(voiceMessages);
	const day = useDay();
	const { canPress, isSharedDevice } = useStore();
	const { send, isBusy } = useVoiceActions();
	const comments = useVoiceComments(voice.id, true);
	const [opened, setOpened] = useState<{ comment: VoiceComment; sheet: "reply" | "flag" } | null>(null);
	const [removing, setRemoving] = useState<VoiceComment | null>(null);
	const rows = comments.data?.pages.flatMap((page) => page.items) ?? [];
	const canReply = canPress("post:reply");
	const remove = async ({ id }: VoiceComment) => {
		setRemoving(null);
		if ((await send("DELETE", `/voices/comment/${id}`)).ok) showToast({ message: t("replyRemoved") });
	};
	const back = () => setOpened(null);
	if (opened?.sheet === "flag")
		return <FlagDialog target={{ kind: "comment", id: opened.comment.id }} onClose={back} />;
	if (opened) {
		const { id, authorName, body } = opened.comment;
		const target = { kind: "comment", id, authorName, text: body, reply: null } as const;
		return <ReplySheet target={target} visibility={visibility} onClose={back} />;
	}
	const nameOf = (comment: VoiceComment) => comment.authorName ?? t("noName");
	/** 返信先の名前。返信先が削除されている場合と、まだ読み込んでいない場合は示さない */
	const targetOf = ({ replyToId }: VoiceComment) => {
		const target = rows.find((row) => row.id === replyToId);
		return target && (target.isStore ? t("store") : nameOf(target));
	};
	return (
		<Sheet isOpen onClose={onClose} title={t("commentsTitle")}>
			<div className="flex flex-col gap-4">
				{(visibility === "page_hidden" || visibility === "preparing" || visibility === "hidden") && (
					<Notice tone="warn">{t(`repliesHidden_${visibility}`)}</Notice>
				)}
				<blockquote className="border-l-2 border-line-strong pl-3 text-body text-ink-2">
					<p className="text-note font-semibold">{voice.authorName ?? t("noName")}</p>
					<p className="[overflow-wrap:anywhere] whitespace-pre-line">{voice.comment ?? t("noComment")}</p>
				</blockquote>
				{comments.error && !comments.data ? (
					<ErrorState error={comments.error} onRetry={() => void comments.refetch()} />
				) : !comments.data ? (
					<SkeletonRows count={3} />
				) : rows.length === 0 ? (
					<p className="text-body text-ink-3">{t("commentsEmpty")}</p>
				) : (
					<ol aria-label={t("commentsTitle")} className="flex flex-col gap-3">
						{rows.map((comment) => (
							<li
								key={comment.id}
								className={cx(
									"flex flex-col gap-1 rounded-m",
									comment.isStore ? "ml-6 bg-surface-2 px-3.5 py-3" : "py-1",
								)}>
								<p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-note text-ink-3">
									<span className="font-semibold [overflow-wrap:anywhere] text-ink-2">
										{comment.isStore ? t("replyLabel") : nameOf(comment)}
									</span>
									<span>{day(comment.createdMs)}</span>
									{targetOf(comment) && <span>{t("inReplyTo", { name: targetOf(comment) ?? "" })}</span>}
									{comment.isFlagged && <Badge tone="warn">{t("flagged")}</Badge>}
								</p>
								<p className="max-w-[60ch] text-body [overflow-wrap:anywhere] whitespace-pre-line">{comment.body}</p>
								{canReply && (
									<div className="flex flex-wrap items-center gap-2 pt-1 empty:hidden">
										{comment.isStore ? (
											<Button variant="quiet" className="-ml-3.5 text-danger!" onClick={() => setRemoving(comment)}>
												{t("removeReply")}
											</Button>
										) : (
											<>
												{canPublish && (
													<Button
														aria-label={`${nameOf(comment)} ${t("reply")}`}
														onClick={() => setOpened({ comment, sheet: "reply" })}>
														{t("reply")}
													</Button>
												)}
												{!comment.isFlagged && !isSharedDevice && (
													<Button
														variant="quiet"
														aria-label={`${nameOf(comment)} ${t("flag")}`}
														onClick={() => setOpened({ comment, sheet: "flag" })}>
														{t("flag")}
													</Button>
												)}
											</>
										)}
									</div>
								)}
							</li>
						))}
					</ol>
				)}
				{comments.hasNextPage && (
					<Button className="w-fit" isBusy={comments.isFetchingNextPage} onClick={() => void comments.fetchNextPage()}>
						{t("more")}
					</Button>
				)}
			</div>
			<ConfirmDialog
				isOpen={removing !== null}
				onClose={() => setRemoving(null)}
				onConfirm={() => removing && void remove(removing)}
				title={t("removeReplyTitle")}
				body={t("removeReplyBodyHidden")}
				confirmLabel={t("removeReply")}
				isBusy={isBusy}
			/>
		</Sheet>
	);
}
