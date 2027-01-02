import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UseGuards,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiParam,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import {
  CreateDishReviewCommentDto,
  QueryDishReviewCommentsDto,
} from '@shared/v1/dto';
import type {
  CreateDishReviewCommentResponse,
  DeleteDishReviewCommentResponse,
  QueryDishReviewCommentsResponse,
} from '@shared/v1/res';
import { AuthAnonGuard, AuthUserGuard } from '../../core/auth/auth.guard';
import type { RequestUser } from '../../core/auth/auth.types';
import { CurrentUser } from '../../core/auth/current-user.decorator';
import { ThrottleGuestWrite } from '../../core/business';
import { ReviewCommentsService } from './review-comments.service';

/**
 * #2377 レビューへのコメント。閲覧は匿名の利用者もでき、書き込みはログインが必要（レビューの投稿と同じ）。
 * 回数を利用者ごとに数えるため、ログインの確認（クラスのガード）を、回数の確認より先に行う
 */
@ApiTags('DishReviews')
@ApiBearerAuth()
@ApiParam({ name: 'id', required: true, description: 'dish_reviews.id' })
@Controller('v1/dish-reviews/:id/comments')
@UseGuards(AuthAnonGuard)
@UsePipes(new ValidationPipe({ whitelist: true, transform: true }))
export class ReviewCommentsController {
  constructor(private readonly comments: ReviewCommentsService) {}

  @Get()
  @ApiOperation({ summary: 'レビューへのコメントと、店舗からの返信の一覧' })
  @ApiResponse({ status: 200, description: '取得成功（古い順）' })
  @ApiResponse({ status: 404, description: 'レビューが無い / 削除済み' })
  list(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() { cursor }: QueryDishReviewCommentsDto,
    @CurrentUser() user: RequestUser,
  ): Promise<QueryDishReviewCommentsResponse> {
    return this.comments.list(id, user.id, cursor);
  }

  @Post()
  @UseGuards(AuthUserGuard)
  @ThrottleGuestWrite()
  @ApiOperation({ summary: 'レビューへのコメント・返信の登録' })
  @ApiResponse({ status: 201, description: '登録成功' })
  @ApiResponse({ status: 404, description: 'レビューまたは返信先が無い' })
  @ApiResponse({ status: 409, description: '同じ ID の別のコメントがある' })
  create(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreateDishReviewCommentDto,
    @CurrentUser() user: RequestUser,
  ): Promise<CreateDishReviewCommentResponse> {
    return this.comments.create(id, user.id, dto);
  }

  @Delete(':commentId')
  @UseGuards(AuthUserGuard)
  @ApiOperation({ summary: '自分のコメントの削除（論理削除）' })
  @ApiParam({ name: 'commentId', description: 'dish_review_comments.id' })
  @ApiResponse({ status: 200, description: '削除成功' })
  @ApiResponse({ status: 403, description: '自分のコメントではない' })
  @ApiResponse({ status: 404, description: 'コメントが無い' })
  remove(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('commentId', ParseUUIDPipe) commentId: string,
    @CurrentUser() user: RequestUser,
  ): Promise<DeleteDishReviewCommentResponse> {
    return this.comments.remove(id, commentId, user.id);
  }
}
