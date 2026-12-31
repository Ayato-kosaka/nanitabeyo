import { IsOptional, IsString } from "class-validator";

/** GET /v1/dish-reviews/:id/comments のクエリ */
export class QueryDishReviewCommentsDto {
	/** 続きを取得する位置。前のページの `nextCursor` */
	@IsOptional()
	@IsString()
	cursor?: string;
}
