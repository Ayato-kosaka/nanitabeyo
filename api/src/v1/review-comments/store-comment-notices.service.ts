import { Injectable, type OnModuleInit } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { noticeLanguageOf } from '@shared/domain/guestNotice';
import {
  COMMENT_NOTICE,
  COMMENT_NOTICE_TEXTS,
  type CommentNoticeKind,
} from '@shared/domain/reviewComment';
import { BusinessTransaction, type Tx } from '../../core/business';
import {
  enqueueOutbox,
  OutboxDispatcher,
  OutboxRegistry,
} from '../../core/ledger';
import { RemoteConfigService } from '../../core/remote-config/remote-config.service';
import { STORE_NAME, storeNameOf } from '../business/stores/store-name';
import { NotificationsRepository } from '../notifications/notifications.repository';
import { NotificationsService } from '../notifications/notifications.service';
import {
  commentNoticeKey,
  commentPushData,
  findCommentRecipients,
} from './comment-recipients';

const TOPIC = 'review.store_comment';
type Payload = { commentId: string };

/**
 * #2377 店舗からの返信を、レビューの投稿者と、返信先の利用者に知らせる。
 *
 * 【設計】通知に出す相手は店舗のため、利用者（actor）のいない通知（NotificationsRepository.createNotice）として作る。
 * 登録と同じトランザクションで積む。返信が保存されたのに、通知だけが失われないようにするため
 */
@Injectable()
export class StoreCommentNoticesService implements OnModuleInit {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly outbox: OutboxRegistry,
    private readonly dispatcher: OutboxDispatcher,
    private readonly remoteConfig: RemoteConfigService,
    private readonly notices: NotificationsRepository,
    private readonly modules: ModuleRef,
  ) {}

  onModuleInit(): void {
    this.outbox.handle(TOPIC, ({ storeId, payload }) =>
      this.deliver(storeId, (payload as Payload).commentId),
    );
  }

  /** 返信の登録と同じトランザクションで呼ぶ。確定した後に `kick` を呼ぶ */
  enqueue(tx: Tx, storeId: string, commentId: string): Promise<void> {
    const payload: Payload = { commentId };
    return enqueueOutbox(tx, storeId, [{ topic: TOPIC, payload }]);
  }

  kick(): void {
    this.dispatcher.kick();
  }

  private async deliver(storeId: string, commentId: string): Promise<void> {
    if (!(await this.remoteConfig.areReviewCommentsPublic())) return;
    const { db } = this.transaction;
    const recipients = await findCommentRecipients(db, commentId);
    if (recipients.length === 0) return;
    const store = await db.stores.findUniqueOrThrow({
      where: { id: storeId },
      select: STORE_NAME,
    });
    for (const recipient of recipients)
      await this.tell(recipient, commentId, storeNameOf(store));
  }

  private async tell(
    { userId, kind }: { userId: string; kind: CommentNoticeKind },
    commentId: string,
    storeName: string,
  ): Promise<void> {
    const notificationId = await this.notices.createNotice(userId, {
      action_type: kind,
      target_table: COMMENT_NOTICE,
      target_id: commentId,
      idempotency_key: commentNoticeKey(kind, commentId),
    });
    // リクエストごとに作られる部品のため、送るときに取り出す（理由は guest-notices.service.ts と同じ）
    const push = await this.modules.resolve(NotificationsService, undefined, {
      strict: false,
    });
    const { allowed } = await push.isPushAllowedForKind(userId, {
      targetTable: COMMENT_NOTICE,
      actionType: kind,
    });
    if (!allowed) return;
    if (!(await this.notices.claimNoticePush(notificationId, userId))) return;
    const { preferred_locale } =
      await this.transaction.db.users.findUniqueOrThrow({
        where: { id: userId },
        select: { preferred_locale: true },
      });
    await push.sendPushNotification(userId, {
      title: storeName,
      body: COMMENT_NOTICE_TEXTS[kind][noticeLanguageOf(preferred_locale)],
      data: commentPushData(commentId),
    });
  }
}
