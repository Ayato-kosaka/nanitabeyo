import type { DishReviewComment } from "@shared/api/v1/res";

/** 名前を表示する相手。利用者の表示名は未設定のことがある */
export const nameOf = ({ author, store }: Pick<DishReviewComment, "author" | "store">): string | null =>
	store?.name || author?.display_name || null;

export type CommentRow =
	| { kind: "comment"; comment: DishReviewComment; isReply: boolean; replyToName: string | null }
	/** 返信先が表示されていない返信の、返信先の位置 */
	| { kind: "missing"; id: string };

/** 並びは API と同じ、登録が古い順。同じ時刻は ID の順 */
const isBefore = (a: DishReviewComment, b: DishReviewComment) =>
	a.createdAt === b.createdAt ? a.id < b.id : a.createdAt < b.createdAt;

/** 読み込んだ分に、続きや自分が送信した分を加える */
export const mergeComments = (
	current: readonly DishReviewComment[],
	added: readonly DishReviewComment[],
): DishReviewComment[] =>
	[...new Map([...current, ...added].map((comment) => [comment.id, comment])).values()].sort((a, b) =>
		isBefore(a, b) ? -1 : 1,
	);

/**
 * 返信を返信先の下に 1 段だけ字下げして並べる。返信への返信も、同じ段に並べる。
 * 返信先は必ず返信より前にある（API の約束）ため、先頭から 1 回たどるだけでよい。
 */
export function toCommentRows(comments: readonly DishReviewComment[]): CommentRow[] {
	const threads: CommentRow[][] = [];
	const threadOf = new Map<string, CommentRow[]>();
	const byId = new Map(comments.map((comment) => [comment.id, comment]));

	for (const comment of comments) {
		const { replyTo } = comment;
		const target = replyTo && byId.get(replyTo.id);
		let thread = replyTo ? threadOf.get(replyTo.id) : undefined;
		if (!thread) {
			thread = replyTo ? [{ kind: "missing", id: replyTo.id }] : [];
			threads.push(thread);
			if (replyTo) threadOf.set(replyTo.id, thread);
		}
		thread.push({
			kind: "comment",
			comment,
			isReply: replyTo !== null,
			replyToName: target ? nameOf(target) : null,
		});
		threadOf.set(comment.id, thread);
	}
	return threads.flat();
}
