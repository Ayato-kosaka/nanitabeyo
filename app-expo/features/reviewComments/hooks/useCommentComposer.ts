import { useCallback, useEffect, useRef, useState } from "react";

import type { ApiError } from "@/hooks/useAPICall";
import { useLogger } from "@/hooks/useLogger";
import { toErrorLogMessage } from "@/lib/errorMessage";
import i18n from "@/lib/i18n";
import { generateUUID } from "@/lib/uuid";
import type { CreateDishReviewCommentDto } from "@shared/api/v1/dto";
import type { DishReviewComment } from "@shared/api/v1/res";
import { COMMENT_MAX, isCommentBody } from "@shared/domain/reviewComment";
import { draftKey, EMPTY_DRAFT, readDraft, saveDraft, type CommentDraft, type ReplyTarget } from "../drafts";

/** この文字数を切ったら、残りの文字数を表示する */
const REMAINING_FROM = 100;

/** 送信できなかった理由。もう一度送信しても同じ結果になるものは、再送を出さない */
function failureOf(error: unknown, isReply: boolean): { message: string; canResend: boolean } {
	const { code, status } = (error ?? {}) as Partial<ApiError>;
	if (code === "network_error") return { message: i18n.t("Common.errors.network"), canResend: true };
	if (status === 404)
		return {
			message: i18n.t(isReply ? "ReviewComments.errors.replyTargetGone" : "ReviewComments.errors.reviewGone"),
			canResend: false,
		};
	if (status === 429) return { message: i18n.t("ReviewComments.errors.tooMany"), canResend: true };
	return { message: i18n.t("ReviewComments.errors.sendFailed"), canResend: true };
}

/** コメントの入力。下書きは、画面を閉じても、レビューごとに残る */
export function useCommentComposer({
	userId,
	reviewId,
	send,
	onSent,
}: {
	userId: string;
	reviewId: string;
	send: (input: CreateDishReviewCommentDto) => Promise<DishReviewComment>;
	onSent: (comment: DishReviewComment) => void;
}) {
	const { logFrontendEvent } = useLogger();
	const key = draftKey(userId, reviewId);
	const [draft, setDraft] = useState(() => readDraft(key));
	const [isSending, setIsSending] = useState(false);
	const [failure, setFailure] = useState<ReturnType<typeof failureOf> | null>(null);
	/** 描画の前に 2 回押されても、1 回だけ送信する */
	const isSendingRef = useRef(false);
	const isMounted = useRef(true);
	useEffect(() => {
		isMounted.current = true;
		return () => {
			isMounted.current = false;
		};
	}, []);

	const change = useCallback(
		(patch: Partial<CommentDraft>) => {
			setFailure(null);
			setDraft((current) => {
				const next = { ...current, ...patch };
				saveDraft(key, next);
				return next;
			});
		},
		[key],
	);

	const submit = useCallback(async () => {
		const { body, replyTo, failed } = draft;
		if (isSendingRef.current || !isCommentBody(body)) return;
		isSendingRef.current = true;
		setIsSending(true);
		setFailure(null);

		const parentCommentId = replyTo?.id ?? null;
		const isSame = failed?.body === body && failed.parentCommentId === parentCommentId;
		const attempt = isSame ? failed : { id: generateUUID(), body, parentCommentId };
		// 応答を待つ間に画面を閉じても、次に送信するときに同じ ID を使う
		saveDraft(key, { body, replyTo, failed: attempt });
		try {
			const sent = await send({ id: attempt.id, body, ...(parentCommentId ? { parentCommentId } : {}) });
			saveDraft(key, EMPTY_DRAFT);
			logFrontendEvent({
				event_name: "review_comment_sent",
				error_level: "log",
				payload: { reviewId, commentId: sent.id, isReply: parentCommentId !== null },
			});
			if (!isMounted.current) return;
			setDraft(EMPTY_DRAFT);
			onSent(sent);
		} catch (error) {
			// 本文は、個人の文章のためログに残さない
			logFrontendEvent({
				event_name: "review_comment_send_failed",
				error_level: "warn",
				payload: { reviewId, error: toErrorLogMessage(error) },
			});
			if (!isMounted.current) return;
			// 別の内容に使われた ID は、もう使えない
			setDraft({ body, replyTo, failed: (error as Partial<ApiError>)?.status === 409 ? null : attempt });
			setFailure(failureOf(error, parentCommentId !== null));
		} finally {
			isSendingRef.current = false;
			if (isMounted.current) setIsSending(false);
		}
	}, [draft, key, logFrontendEvent, onSent, reviewId, send]);

	const remaining = COMMENT_MAX - Array.from(draft.body).length;
	return {
		body: draft.body,
		replyTo: draft.replyTo,
		isSending,
		failure,
		canSend: isCommentBody(draft.body),
		/** 上限まで 100 文字を切ったときの残り。上限を超えると負 */
		remaining: remaining <= REMAINING_FROM ? remaining : null,
		setBody: useCallback((body: string) => change({ body }), [change]),
		setReplyTo: useCallback((replyTo: ReplyTarget | null) => change({ replyTo }), [change]),
		submit,
	};
}
