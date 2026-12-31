import { IsOptional, IsUUID } from "class-validator";
import { IsCommentBody } from "../is-comment-body";

/** POST /v1/dish-reviews/:id/comments のリクエスト */
export class CreateDishReviewCommentDto {
	/** コメントの ID。画面が決めて送る。同じ ID で送信し直しても、2 件にならない */
	@IsUUID()
	id!: string;

	/** 本文。先頭の字下げと改行は、そのまま保存する */
	@IsCommentBody()
	body!: string;

	/** 返信先のコメント。レビューへの直接のコメントでは送らない */
	@IsOptional()
	@IsUUID()
	parentCommentId?: string;
}
