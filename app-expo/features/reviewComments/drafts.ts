/** 返信先。表示名は未設定のことがある */
export type ReplyTarget = { id: string; name: string | null };

export type CommentDraft = {
	body: string;
	replyTo: ReplyTarget | null;
	/** 送信に失敗した内容。同じ内容を再送するときは同じ ID を使い、1 回目が届いていても 2 件にしない */
	failed: { id: string; body: string; parentCommentId: string | null } | null;
};

export const EMPTY_DRAFT: CommentDraft = { body: "", replyTo: null, failed: null };

const drafts = new Map<string, CommentDraft>();

/** 画面を閉じても残す下書き。別の人がログインしたときに見えないよう、利用者ごとに分ける */
export const draftKey = (userId: string, reviewId: string): string => `${userId}:${reviewId}`;

export const readDraft = (key: string): CommentDraft => drafts.get(key) ?? EMPTY_DRAFT;

export const saveDraft = (key: string, draft: CommentDraft): void => {
	if (draft.body === "" && !draft.replyTo) drafts.delete(key);
	else drafts.set(key, draft);
};
