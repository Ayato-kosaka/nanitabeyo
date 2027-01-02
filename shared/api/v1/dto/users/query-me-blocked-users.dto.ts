import { IsOptional, IsString } from "class-validator";

/** GET /v1/users/me/blocked-users のクエリ */
export class QueryMeBlockedUsersDto {
	/** 続きを取得する位置。前のページの `nextCursor` */
	@IsOptional()
	@IsString()
	cursor?: string;
}
