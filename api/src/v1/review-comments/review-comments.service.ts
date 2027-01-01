import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { COMMENT_NOTICE } from '@shared/domain/reviewComment';
import type { CreateDishReviewCommentDto } from '@shared/v1/dto';
import type {
  DeleteDishReviewCommentResponse,
  DishReviewComment,
  QueryDishReviewCommentsResponse,
} from '@shared/v1/res';
import { CloudTasksService } from '../../core/cloud-tasks/cloud-tasks.service';
import { AppLoggerService } from '../../core/logger/logger.service';
import { RemoteConfigService } from '../../core/remote-config/remote-config.service';
import { PrismaService } from '../../prisma/prisma.service';
import { STORE_NAME, storeNameOf } from '../business/stores/store-name';
import { NOT_AUTHORED_BY_DELETED_USER } from '../dish-media/deleted-user-filter';
import { whereReviewsExcept } from '../user-blocks/user-blocks';
import { UserBlocks } from '../user-blocks/user-blocks.service';
import { UsersAssembler } from '../users/users.assembler';
import { commentNoticeKey, findCommentRecipients } from './comment-recipients';
import { type CommentRow, isShownTo, readComments } from './shown-comments';

const PAGE_SIZE = 30;

/**
 * #2377 利用者による、レビューへのコメントと返信。
 *
 * 【設計】
 * - 本文を、ログに書かない。
 * - 公開の前（v1_review_comments_enabled）は、一覧を空で返し、登録を受け付けない。
 */
@Injectable()
export class ReviewCommentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly remoteConfig: RemoteConfigService,
    private readonly assembler: UsersAssembler,
    private readonly cloudTasks: CloudTasksService,
    private readonly logger: AppLoggerService,
    private readonly blocks: UserBlocks,
  ) {}

  private get db() {
    return this.prisma.prisma;
  }

  async list(
    reviewId: string,
    viewerId: string,
    cursor: string | undefined,
  ): Promise<QueryDishReviewCommentsResponse> {
    if (!(await this.remoteConfig.areReviewCommentsPublic()))
      return { data: [], nextCursor: null };
    await this.assertReview(reviewId, viewerId);
    const { rows, nextCursor } = await readComments(
      this.db,
      reviewId,
      isShownTo(viewerId),
      { cursor, limit: PAGE_SIZE },
    );
    return { data: await this.toComments(rows, viewerId), nextCursor };
  }

  async create(
    reviewId: string,
    userId: string,
    { id, body, ...input }: CreateDishReviewCommentDto,
  ): Promise<DishReviewComment> {
    if (!(await this.remoteConfig.areReviewCommentsPublic()))
      throw new NotFoundException('Review comments are not available');
    await this.assertReview(reviewId, userId);
    const parentCommentId = input.parentCommentId ?? null;
    if (
      parentCommentId &&
      !(await this.read(reviewId, parentCommentId, userId))
    )
      throw new NotFoundException('Parent comment not found');
    const row = await this.prisma.withTransaction(
      async (tx) => {
        // 同じ ID の送信し直しは、1 回目の結果を返す
        const { count } = await tx.dish_review_comments.createMany({
          data: {
            id,
            dish_review_id: reviewId,
            user_id: userId,
            parent_comment_id: parentCommentId,
            body,
            written_by: userId,
          },
          skipDuplicates: true,
        });
        const saved = await this.read(reviewId, id, userId, tx);
        if (
          saved?.user_id === userId &&
          saved.parent_comment_id === parentCommentId &&
          saved.body === body
        )
          return saved;
        // 本人に表示できないコメント（退会した人のものなど）は、断るだけでなく、登録も取り消す
        throw count > 0
          ? new NotFoundException('Review not found')
          : new ConflictException('Comment ID is already used');
      },
      { isPrivate: true },
    );
    this.logger.log('ReviewCommentCreated', 'create', {
      commentId: id,
      reviewId,
    });
    await this.notify(id, userId);
    const [comment] = await this.toComments([row], userId);
    return comment;
  }

  /** 削除済みの自分のコメントは、もう一度削除しても成功とする（レビューの削除と同じ） */
  async remove(
    reviewId: string,
    commentId: string,
    userId: string,
  ): Promise<DeleteDishReviewCommentResponse> {
    const row = await this.db.dish_review_comments.findUnique({
      where: { id: commentId },
      select: { dish_review_id: true, user_id: true },
    });
    if (row?.dish_review_id !== reviewId)
      throw new NotFoundException('Comment not found');
    if (row.user_id !== userId)
      throw new ForbiddenException('Not the owner of this comment');
    const now = new Date();
    await this.db.dish_review_comments.updateMany({
      where: { id: commentId, deleted_at: null },
      data: { deleted_at: now, updated_at: now, lock_no: { increment: 1 } },
    });
    return { id: commentId };
  }

  /** #2402 ブロックの関係にある人のレビューは、削除されたレビューと同じ応答にする */
  private async assertReview(
    reviewId: string,
    viewerId: string,
  ): Promise<void> {
    const review = await this.db.dish_reviews.count({
      where: {
        id: reviewId,
        deleted_at: null,
        ...NOT_AUTHORED_BY_DELETED_USER,
        ...whereReviewsExcept(await this.blocks.of(viewerId)),
      },
    });
    if (review === 0) throw new NotFoundException('Review not found');
  }

  private async read(
    reviewId: string,
    commentId: string,
    viewerId: string,
    db: Parameters<typeof readComments>[0] = this.db,
  ): Promise<CommentRow | undefined> {
    const { rows } = await readComments(db, reviewId, isShownTo(viewerId), {
      limit: 1,
      only: commentId,
    });
    return rows[0];
  }

  private async toComments(
    rows: readonly CommentRow[],
    viewerId: string,
  ): Promise<DishReviewComment[]> {
    const storeIds = rows.flatMap((row) => row.owner_store_id ?? []);
    const [users, stores] = await Promise.all([
      this.db.users.findMany({
        where: { id: { in: rows.flatMap((row) => row.user_id ?? []) } },
      }),
      // 店舗向けの表は、店舗の返信があるときだけ読む（表が無い DB でも動作させるため）
      storeIds.length === 0
        ? []
        : this.db.stores.findMany({
            where: { id: { in: storeIds } },
            select: { id: true, ...STORE_NAME },
          }),
    ]);
    const authors = new Map(
      users.map((user) => {
        const { id, display_name, avatarUrls } =
          this.assembler.enrichUserProfileWithAvatarUrls(user);
        return [id, { id, display_name, avatarUrls }] as const;
      }),
    );
    const names = new Map(
      stores.map((store) => [store.id, storeNameOf(store)] as const),
    );
    return rows.map((row) => ({
      id: row.id,
      body: row.body,
      createdAt: row.created_at.toISOString(),
      author: (row.user_id && authors.get(row.user_id)) || null,
      store: row.owner_store_id
        ? { name: names.get(row.owner_store_id) ?? '' }
        : null,
      replyTo: row.parent_comment_id
        ? { id: row.parent_comment_id, isAvailable: row.is_parent_shown }
        : null,
      isMine: row.user_id === viewerId,
    }));
  }

  /** 登録は完了しているため、通知の依頼に失敗しても、登録の結果は変えない */
  private async notify(commentId: string, actorId: string): Promise<void> {
    try {
      for (const { kind } of await findCommentRecipients(this.db, commentId))
        await this.cloudTasks.enqueueNotification({
          actionType: kind,
          targetTable: COMMENT_NOTICE,
          targetId: commentId,
          actorId,
          idempotencyKey: commentNoticeKey(kind, commentId),
        });
    } catch (error) {
      this.logger.error('EnqueueNotificationFailed', 'create', {
        commentId,
        error_name: error instanceof Error ? error.name : 'unknown',
      });
    }
  }
}
