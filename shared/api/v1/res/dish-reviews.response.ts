import { SupabaseDishReviews } from "../../../converters/convert_dish_reviews";
import type { PaginatedResponse } from "./paginated-response";
import type { UserProfile } from "./users.response";

/** POST /v1/dish-reviews のレスポンス型 */
export type CreateDishReviewResponse = SupabaseDishReviews;

/** POST /v1/dish-reviews/:id/likes/:userId のレスポンス型 */
export type LikeDishReviewResponse = void;

/** PATCH /v1/dish-reviews/:id のレスポンス型 (#1513) */
export type UpdateDishReviewResponse = SupabaseDishReviews;

/**
 * DELETE /v1/dish-reviews/:id のレスポンス型 (#1513)
 *
 * 論理削除なので行は残るが、返すのは「消えた」という事実だけにする。
 * 削除済みの本文をレスポンスへ載せると、クライアントのキャッシュに再表示される余地が残る。
 */
export type DeleteDishReviewResponse = {
	/** 論理削除した dish_reviews.id */
	id: string;
	/** 論理削除日時 (ISO8601) */
	deletedAt: string;
};

/**
 * #2377 レビューへのコメント、または店舗からの返信。`author` と `store` のどちらか一方だけが入る。
 */
export type DishReviewComment = {
	id: string;
	body: string;
	createdAt: string;
	/** コメントした利用者 */
	author: Pick<UserProfile, "id" | "display_name" | "avatarUrls"> | null;
	/** 店舗の公式アカウント。担当者の名前は返さない */
	store: { name: string } | null;
	/**
	 * 返信先のコメント。レビューへの直接のコメントでは null。
	 * isAvailable が false の場合は、返信先が表示されていない。画面には「削除された返信」と表示する
	 */
	replyTo: { id: string; isAvailable: boolean } | null;
	/** 自分のコメントか。削除できるのは、自分のコメントだけ */
	isMine: boolean;
};

/** GET /v1/dish-reviews/:id/comments のレスポンス型。古い順。返信先は、必ず返信より前にある */
export type QueryDishReviewCommentsResponse = PaginatedResponse<DishReviewComment>;

/** POST /v1/dish-reviews/:id/comments のレスポンス型 */
export type CreateDishReviewCommentResponse = DishReviewComment;

/** DELETE /v1/dish-reviews/:id/comments/:commentId のレスポンス型 */
export type DeleteDishReviewCommentResponse = {
	/** 削除したコメントの ID */
	id: string;
};
